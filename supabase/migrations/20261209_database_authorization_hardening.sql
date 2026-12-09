begin;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'appointments'
      and policyname = 'appointments_member_all' and permissive = 'PERMISSIVE'
  ) or not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'clients'
      and policyname = 'clients_member_all' and permissive = 'PERMISSIVE'
  ) then
    raise exception 'authorization_hardening_expected_member_policies_missing';
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.notification_jobs'::regclass
      and conname = 'notification_jobs_appointment_type_unique'
  ) then
    raise exception 'authorization_hardening_notification_unique_constraint_missing';
  end if;

  if exists (
    select 1 from public.notification_jobs j
    join public.appointments a on a.id = j.appointment_id
    where j.org_id is distinct from a.org_id
  ) then
    raise exception 'authorization_hardening_notification_tenant_mismatches_exist';
  end if;
end;
$$;

-- Keep the existing membership model, but make its security boundary explicit.
create or replace function public.is_org_member(_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.org_members om
    where om.org_id = _org_id
      and om.user_id = auth.uid()
  );
$$;

revoke all on function public.is_org_member(uuid) from public, anon;
grant execute on function public.is_org_member(uuid) to authenticated, service_role;

create or replace function public.is_customer_in_org(_org_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, auth
as $$
  select auth.uid() is not null and exists (
    select 1 from public.clients c
    where c.org_id = _org_id and c.user_id = auth.uid() and c.is_active
  );
$$;

create or replace function public.is_customer_client(_client_id uuid, _org_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, auth
as $$
  select auth.uid() is not null and exists (
    select 1 from public.clients c
    where c.id = _client_id and c.org_id = _org_id
      and c.user_id = auth.uid() and c.is_active
  );
$$;

create or replace function public.is_valid_customer_booking(
  _client_id uuid, _org_id uuid, _service_id uuid, _staff_id uuid
)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, auth
as $$
  select public.is_customer_client(_client_id, _org_id)
    and exists (
      select 1 from public.appointment_types t
      where t.id = _service_id and t.org_id = _org_id and t.is_active
    )
    and exists (
      select 1 from public.staff s
      join public.staff_appointment_types sat on sat.staff_id = s.id
      where s.id = _staff_id and s.org_id = _org_id and s.is_active
        and sat.appointment_type_id = _service_id
    );
$$;

revoke all on function public.is_customer_in_org(uuid) from public, anon;
revoke all on function public.is_customer_client(uuid, uuid) from public, anon;
revoke all on function public.is_valid_customer_booking(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.is_customer_in_org(uuid) to authenticated, service_role;
grant execute on function public.is_customer_client(uuid, uuid) to authenticated, service_role;
grant execute on function public.is_valid_customer_booking(uuid, uuid, uuid, uuid) to authenticated, service_role;

create or replace function public.link_customer_client(p_org_id uuid)
returns text language plpgsql security definer
set search_path = pg_catalog, public, auth
as $$
declare
  current_user_id uuid := auth.uid();
  auth_email text;
  email_is_verified boolean;
  matching_count integer;
  target_client_id uuid;
  target_user_id uuid;
begin
  if current_user_id is null then return 'unauthenticated'; end if;
  select lower(trim(coalesce(u.email, ''))), u.email_confirmed_at is not null
  into auth_email, email_is_verified from auth.users u where u.id = current_user_id;
  if exists (select 1 from public.clients c where c.org_id = p_org_id and c.user_id = current_user_id) then
    return 'linked';
  end if;
  if coalesce(auth_email, '') = '' or not coalesce(email_is_verified, false)
    or auth_email <> lower(trim(coalesce(auth.jwt() ->> 'email', ''))) then
    return 'email_unverified';
  end if;
  select count(*) into matching_count from public.clients c
  where c.org_id = p_org_id and c.is_active and c.user_id is null
    and lower(trim(coalesce(c.email, ''))) = auth_email;
  if matching_count = 0 then return 'not_found'; end if;
  if matching_count > 1 then return 'ambiguous'; end if;
  select c.id, c.user_id into target_client_id, target_user_id from public.clients c
  where c.org_id = p_org_id and c.is_active
    and lower(trim(coalesce(c.email, ''))) = auth_email for update;
  if target_user_id is not null and target_user_id <> current_user_id then return 'conflict'; end if;
  update public.clients c set user_id = current_user_id
  where c.id = target_client_id and c.org_id = p_org_id and c.user_id is null;
  return 'linked';
end;
$$;

create or replace function public.link_customer_clients()
returns table (org_id uuid, client_id uuid, client_name text, client_email text)
language plpgsql security definer
set search_path = pg_catalog, public, auth
as $$
declare
  current_user_id uuid := auth.uid();
  auth_email text;
  email_is_verified boolean;
begin
  if current_user_id is null then return; end if;
  select lower(trim(coalesce(u.email, ''))), u.email_confirmed_at is not null
  into auth_email, email_is_verified from auth.users u where u.id = current_user_id;
  if coalesce(email_is_verified, false) and coalesce(auth_email, '') <> ''
    and auth_email = lower(trim(coalesce(auth.jwt() ->> 'email', ''))) then
    update public.clients c set user_id = current_user_id
    where c.user_id is null and c.is_active and lower(trim(coalesce(c.email, ''))) = auth_email;
  end if;
  return query
  select c.org_id, c.id,
    coalesce(nullif(c.name, ''), trim(c.first_name || ' ' || c.last_name)), c.email
  from public.clients c where c.user_id = current_user_id and c.is_active
  order by c.created_at asc;
end;
$$;

revoke all on function public.link_customer_client(uuid) from public, anon;
revoke all on function public.link_customer_clients() from public, anon;
grant execute on function public.link_customer_client(uuid) to authenticated;
grant execute on function public.link_customer_clients() to authenticated;

drop policy if exists organization_profiles_customer_read_via_verified_client on public.organization_profiles;
create policy organization_profiles_customer_read_via_verified_client
  on public.organization_profiles for select to authenticated
  using (public.is_customer_in_org(org_id));

alter table public.appointments enable row level security;
alter table public.clients enable row level security;

-- Restrictive policies fence legacy permissive paths. The customer own-row
-- clients SELECT policy is intentionally removed because RLS cannot mask notes.
drop policy if exists appointments_authorization_select_fence on public.appointments;
create policy appointments_authorization_select_fence
  on public.appointments as restrictive for select to authenticated
  using (
    public.is_org_member(org_id)
    or public.is_customer_client(client_id, org_id)
  );

drop policy if exists appointments_customer_select_via_verified_client on public.appointments;
create policy appointments_customer_select_via_verified_client
  on public.appointments for select to authenticated
  using (public.is_customer_client(client_id, org_id));

drop policy if exists appointment_types_customer_read_via_verified_client on public.appointment_types;
create policy appointment_types_customer_read_via_verified_client
  on public.appointment_types for select to authenticated
  using (is_active and public.is_customer_in_org(org_id));

drop policy if exists staff_customer_read_via_verified_client on public.staff;
create policy staff_customer_read_via_verified_client
  on public.staff for select to authenticated
  using (is_active and public.is_customer_in_org(org_id));

drop policy if exists staff_appointment_types_customer_read_via_verified_client on public.staff_appointment_types;
create policy staff_appointment_types_customer_read_via_verified_client
  on public.staff_appointment_types for select to authenticated
  using (exists (
    select 1 from public.staff s
    where s.id = staff_appointment_types.staff_id
      and public.is_customer_in_org(s.org_id)
  ));

drop policy if exists working_hours_customer_read_via_verified_client on public.working_hours;
create policy working_hours_customer_read_via_verified_client
  on public.working_hours for select to authenticated
  using (public.is_customer_in_org(org_id));

drop policy if exists appointments_authorization_insert_fence on public.appointments;
create policy appointments_authorization_insert_fence
  on public.appointments as restrictive for insert to authenticated
  with check (
    public.is_org_member(org_id)
    or (
      status = 'confirmed'
      and notes is null
      and public.is_valid_customer_booking(client_id, org_id, appointment_type_id, staff_id)
    )
  );

drop policy if exists appointments_customer_insert_via_verified_client on public.appointments;
create policy appointments_customer_insert_via_verified_client
  on public.appointments for insert to authenticated
  with check (
    status = 'confirmed' and notes is null
    and public.is_valid_customer_booking(client_id, org_id, appointment_type_id, staff_id)
  );

drop policy if exists appointments_authorization_update_fence on public.appointments;
create policy appointments_authorization_update_fence
  on public.appointments as restrictive for update to authenticated
  using (
    public.is_org_member(org_id)
    or public.is_customer_client(client_id, org_id)
  )
  with check (
    public.is_org_member(org_id)
    or (
      status = 'cancelled'
      and public.is_customer_client(client_id, org_id)
    )
  );

drop policy if exists appointments_customer_cancel_via_verified_client on public.appointments;
create policy appointments_customer_cancel_via_verified_client
  on public.appointments for update to authenticated
  using (public.is_customer_client(client_id, org_id))
  with check (status = 'cancelled' and public.is_customer_client(client_id, org_id));

drop policy if exists appointments_authorization_delete_fence on public.appointments;
create policy appointments_authorization_delete_fence
  on public.appointments as restrictive for delete to authenticated
  using (public.is_org_member(org_id));

drop policy if exists appointments_authorization_anon_fence on public.appointments;
create policy appointments_authorization_anon_fence
  on public.appointments as restrictive for all to anon
  using (false) with check (false);

drop policy if exists clients_authorization_select_fence on public.clients;
create policy clients_authorization_select_fence
  on public.clients as restrictive for select to authenticated
  using (public.is_org_member(org_id));

drop policy if exists clients_customer_link_unlinked on public.clients;
drop policy if exists clients_customer_select_own on public.clients;

drop policy if exists clients_authorization_insert_fence on public.clients;
create policy clients_authorization_insert_fence
  on public.clients as restrictive for insert to authenticated
  with check (public.is_org_member(org_id));

drop policy if exists clients_authorization_update_fence on public.clients;
create policy clients_authorization_update_fence
  on public.clients as restrictive for update to authenticated
  using (
    public.is_org_member(org_id)
  )
  with check (public.is_org_member(org_id));

drop policy if exists clients_authorization_delete_fence on public.clients;
create policy clients_authorization_delete_fence
  on public.clients as restrictive for delete to authenticated
  using (public.is_org_member(org_id));

drop policy if exists clients_authorization_anon_fence on public.clients;
create policy clients_authorization_anon_fence
  on public.clients as restrictive for all to anon
  using (false) with check (false);

create or replace function public.guard_client_authorization_fields()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if auth.role() = 'service_role' or session_user in ('postgres', 'supabase_admin') then
    if tg_op = 'DELETE' then return old; end if;
    if tg_op = 'UPDATE' and (new.id is distinct from old.id or new.org_id is distinct from old.org_id) then
      raise exception 'client_tenant_fields_immutable' using errcode = '42501';
    end if;
    return new;
  end if;

  if auth.uid() is null then
    raise exception 'client_write_not_authorized' using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    if public.is_org_member(old.org_id) then return old; end if;
    raise exception 'client_write_not_authorized' using errcode = '42501';
  end if;

  if public.is_org_member(new.org_id) then
    if tg_op = 'UPDATE' and (new.id is distinct from old.id or new.org_id is distinct from old.org_id) then
      raise exception 'client_tenant_fields_immutable' using errcode = '42501';
    end if;
    return new;
  end if;

  -- The security-definer linking RPC is the only customer-side client write.
  -- It may attach an unlinked row only after checking auth.users confirmation.
  if tg_op = 'UPDATE'
    and old.user_id is null
    and new.user_id = auth.uid()
    and lower(trim(coalesce(new.email, ''))) <> ''
    and lower(trim(coalesce(new.email, ''))) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
    and exists (
      select 1 from auth.users u
      where u.id = auth.uid()
        and u.email_confirmed_at is not null
        and lower(trim(coalesce(u.email, ''))) = lower(trim(coalesce(new.email, '')))
    )
    and (to_jsonb(new) - 'user_id') is not distinct from (to_jsonb(old) - 'user_id') then
    return new;
  end if;

  raise exception 'client_write_not_authorized' using errcode = '42501';
end;
$$;

revoke all on function public.guard_client_authorization_fields() from public, anon, authenticated;
drop trigger if exists clients_authorization_fields_guard on public.clients;
create trigger clients_authorization_fields_guard
before insert or update or delete on public.clients
for each row execute function public.guard_client_authorization_fields();

create or replace function public.guard_appointment_authorization_fields()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  is_member boolean;
  is_customer boolean;
  is_database_operator boolean := session_user in ('postgres', 'supabase_admin');
begin
  if tg_op = 'DELETE' then
    if public.is_org_member(old.org_id) or auth.role() = 'service_role' or is_database_operator then return old; end if;
    raise exception 'appointment_write_not_authorized' using errcode = '42501';
  end if;

  -- Authorization exceptions never bypass cross-tenant relationship checks.
  if not exists (
    select 1 from public.clients c where c.id = new.client_id and c.org_id = new.org_id
  ) or not exists (
    select 1 from public.appointment_types t where t.id = new.appointment_type_id and t.org_id = new.org_id
  ) or not exists (
    select 1 from public.staff s where s.id = new.staff_id and s.org_id = new.org_id
  ) then
    raise exception 'appointment_tenant_relationship_mismatch' using errcode = '23514';
  end if;

  if tg_op = 'UPDATE' and new.org_id is distinct from old.org_id then
    raise exception 'appointment_tenant_immutable' using errcode = '42501';
  end if;

  if auth.role() = 'service_role' or is_database_operator then return new; end if;

  if auth.uid() is null then
    raise exception 'appointment_write_not_authorized' using errcode = '42501';
  end if;

  is_member := public.is_org_member(new.org_id);
  is_customer := public.is_customer_client(new.client_id, new.org_id);

  if tg_op = 'UPDATE' then
    if new.org_id is distinct from old.org_id then
      raise exception 'appointment_tenant_immutable' using errcode = '42501';
    end if;

    if not is_member then
      if not is_customer
        or old.status <> 'confirmed'
        or new.status <> 'cancelled'
        or old.start_at <= now()
        or (to_jsonb(new) - 'status') is distinct from (to_jsonb(old) - 'status') then
        raise exception 'customer_appointment_update_not_authorized' using errcode = '42501';
      end if;
      return new;
    end if;
  elsif not is_member then
    if not is_customer
      or new.status <> 'confirmed'
      or new.notes is not null then
      raise exception 'customer_appointment_insert_not_authorized' using errcode = '42501';
    end if;

    if not public.is_valid_customer_booking(new.client_id, new.org_id, new.appointment_type_id, new.staff_id) then
      raise exception 'customer_appointment_relationship_not_authorized' using errcode = '42501';
    end if;

    -- Do not let a customer choose an appointment identifier or backdate it.
    new.id := gen_random_uuid();
    new.created_at := now();
    return new;
  end if;

  return new;
end;
$$;

revoke all on function public.guard_appointment_authorization_fields() from public, anon, authenticated;
drop trigger if exists appointments_authorization_fields_guard on public.appointments;
create trigger appointments_authorization_fields_guard
before insert or update or delete on public.appointments
for each row execute function public.guard_appointment_authorization_fields();

-- Include org_id in notification synchronization decisions and reject legacy
-- job/appointment tenant mismatches before touching any queued notification.
create or replace function public.sync_appointment_notification_jobs()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if new.org_id is not distinct from old.org_id
    and new.start_at is not distinct from old.start_at
    and new.client_id is not distinct from old.client_id
    and new.end_at is not distinct from old.end_at
    and new.staff_id is not distinct from old.staff_id
    and new.appointment_type_id is not distinct from old.appointment_type_id
    and new.status is not distinct from old.status then
    return new;
  end if;

  perform 1 from public.notification_jobs j
  where j.appointment_id = new.id
  order by j.id
  for update;

  if exists (
    select 1 from public.notification_jobs j
    where j.appointment_id = new.id
      and j.org_id is distinct from new.org_id
  ) then
    raise exception 'notification_tenant_mismatch' using errcode = '23514';
  end if;

  if (new.start_at is distinct from old.start_at or new.client_id is distinct from old.client_id
    or new.end_at is distinct from old.end_at or new.staff_id is distinct from old.staff_id
    or new.appointment_type_id is distinct from old.appointment_type_id)
    and exists (
      select 1 from public.notification_jobs j
      where j.appointment_id = new.id and j.org_id = new.org_id and j.status = 'processing'
    ) then
    raise exception 'notification_in_progress' using errcode = '55P03';
  end if;

  if new.status <> 'confirmed' then
    update public.notification_jobs
    set status = 'failed', last_error = 'non_retryable:appointment_not_confirmed', processed_at = now()
    where appointment_id = new.id and org_id = new.org_id and status = 'pending';
    return new;
  end if;

  update public.notification_jobs set client_id = new.client_id
  where appointment_id = new.id and org_id = new.org_id and status = 'pending';

  update public.notification_jobs set scheduled_for = greatest(now(), new.start_at - interval '24 hours')
  where appointment_id = new.id and org_id = new.org_id and type = 'appointment_reminder' and status = 'pending';

  if new.start_at >= now() + interval '24 hours' then
    insert into public.notification_jobs(org_id, appointment_id, client_id, type, status, scheduled_for)
    values (new.org_id, new.id, new.client_id, 'appointment_reminder', 'pending', new.start_at - interval '24 hours')
    on conflict on constraint notification_jobs_appointment_type_unique do nothing;
  end if;

  return new;
end;
$$;

revoke all on function public.sync_appointment_notification_jobs() from public, anon, authenticated;

commit;

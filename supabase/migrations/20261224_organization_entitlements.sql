begin;

-- Payment-provider-neutral entitlement; only the trusted billing backend may update it.
create table public.organization_subscriptions (
  org_id uuid primary key references public.organizations(id) on delete restrict,
  status text not null check (status in ('active','past_due','cancelled')),
  current_period_end timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table public.organization_subscriptions enable row level security;
revoke all on public.organization_subscriptions from public, anon, authenticated;
grant select, insert, update on public.organization_subscriptions to service_role;

create function public.organization_can_write(p_org_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.organizations o where o.id=p_org_id)
    and (
      exists (select 1 from public.organization_subscriptions s
        where s.org_id=p_org_id and s.status='active' and s.current_period_end>statement_timestamp())
      or exists (select 1 from public.organization_trials t
        where t.org_id=p_org_id and t.ends_at>statement_timestamp())
      or (not exists (select 1 from public.organization_trials t where t.org_id=p_org_id)
          and not exists (select 1 from public.organization_subscriptions s where s.org_id=p_org_id))
    );
$$;
revoke all on function public.organization_can_write(uuid) from public, anon, authenticated;
grant execute on function public.organization_can_write(uuid) to service_role;

create function public.get_organization_access(p_org_id uuid)
returns table (access_state text, access_ends_at timestamptz, can_write boolean)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (select 1 from public.org_members m where m.org_id=p_org_id and m.user_id=auth.uid()) then
    raise exception 'organization_access_denied' using errcode='42501';
  end if;
  return query
    select case
      when s.status='active' and s.current_period_end>statement_timestamp() then 'paid_active'
      when t.ends_at>statement_timestamp() then 'trial_active'
      when s.org_id is null and t.org_id is null then 'legacy'
      else 'read_only' end,
      case when s.status='active' and s.current_period_end>statement_timestamp() then s.current_period_end else t.ends_at end,
      public.organization_can_write(p_org_id)
    from public.organizations o
    left join public.organization_trials t on t.org_id=o.id
    left join public.organization_subscriptions s on s.org_id=o.id
    where o.id=p_org_id;
end;
$$;
revoke all on function public.get_organization_access(uuid) from public, anon;
grant execute on function public.get_organization_access(uuid) to authenticated;

create function public.enforce_organization_write_access()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  old_org uuid;
  new_org uuid;
begin
  if tg_op <> 'INSERT' then
    old_org := (to_jsonb(old)->>tg_argv[0])::uuid;
    if old_org is null or ((tg_op<>'DELETE' or exists(select 1 from public.organizations o where o.id=old_org)) and not public.organization_can_write(old_org)) then
      raise exception 'organization_read_only' using errcode='42501';
    end if;
  end if;
  if tg_op <> 'DELETE' then
    new_org := (to_jsonb(new)->>tg_argv[0])::uuid;
    if new_org is null or not public.organization_can_write(new_org) then
      raise exception 'organization_read_only' using errcode='42501';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.enforce_organization_write_access() from public, anon, authenticated;

create function public.enforce_staff_service_write_access()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  staff_org uuid;
  service_org uuid;
begin
  if tg_op <> 'INSERT' then
    select s.org_id into staff_org from public.staff s where s.id=old.staff_id;
    select a.org_id into service_org from public.appointment_types a where a.id=old.appointment_type_id;
    -- FK cascades can remove the parent before the mapping; parent guard already checked its access.
    if (staff_org is not null and not public.organization_can_write(staff_org))
       or (service_org is not null and not public.organization_can_write(service_org)) then
      raise exception 'organization_read_only' using errcode='42501';
    end if;
  end if;
  if tg_op <> 'DELETE' then
    select s.org_id into staff_org from public.staff s where s.id=new.staff_id;
    select a.org_id into service_org from public.appointment_types a where a.id=new.appointment_type_id;
    if staff_org is null or service_org is null or staff_org<>service_org or not public.organization_can_write(staff_org) then
      raise exception 'organization_read_only' using errcode='42501';
    end if;
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.enforce_staff_service_write_access() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['appointments','clients','staff','appointment_types','working_hours','organization_profiles','org_members','booking_email_challenges','tasks'] loop
    execute format('create trigger organization_write_access_guard before insert or update or delete on public.%I for each row execute function public.enforce_organization_write_access(%L)',t,'org_id');
  end loop;
end;
$$;
create trigger organization_write_access_guard before update or delete on public.organizations
for each row execute function public.enforce_organization_write_access('id');
create trigger organization_write_access_guard before insert or update or delete on public.staff_appointment_types
for each row execute function public.enforce_staff_service_write_access();

notify pgrst,'reload schema';
commit;

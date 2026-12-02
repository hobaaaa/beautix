begin;

-- Public writes must pass through the server's CAPTCHA and rate-limit checks.
revoke all on function public.create_public_booking(text, uuid, uuid, date, time, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_public_booking(text, uuid, uuid, date, time, text, text, text, text, text) to service_role;

-- Enforce booking invariants even when authenticated clients bypass the API.
create or replace function public.validate_appointment_booking()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  duration integer;
  local_start timestamp;
  opens time;
  closes time;
begin
  -- Historical terminal records (e.g. demo/import data) do not reserve a new booking.
  -- Customer INSERT policy independently requires status = confirmed.
  if new.status <> 'confirmed' then return new; end if;
  if TG_OP = 'UPDATE' and old.status = 'confirmed' and new.start_at = old.start_at and new.end_at = old.end_at
    and new.org_id = old.org_id and new.client_id = old.client_id
    and new.appointment_type_id = old.appointment_type_id and new.staff_id = old.staff_id then
    return new;
  end if;
  select t.duration_minutes into duration from public.appointment_types t
  where t.id = new.appointment_type_id and t.org_id = new.org_id and t.is_active;
  if duration is null or duration <= 0 or new.start_at is null or new.end_at is null
    or new.start_at <= now() or new.end_at <> new.start_at + make_interval(mins => duration) then
    raise exception 'invalid_booking_window' using errcode = '23514';
  end if;
  if not exists (select 1 from public.clients c where c.id = new.client_id and c.org_id = new.org_id and c.is_active)
    or not exists (select 1 from public.staff s join public.staff_appointment_types m on m.staff_id = s.id
      where s.id = new.staff_id and s.org_id = new.org_id and s.is_active and m.appointment_type_id = new.appointment_type_id) then
    raise exception 'invalid_booking_relationship' using errcode = '23514';
  end if;
  local_start := new.start_at at time zone 'Europe/Istanbul';
  select w.start_time, w.end_time into opens, closes from public.working_hours w
    where w.org_id = new.org_id and w.day_of_week = extract(isodow from local_start)::integer;
  if opens is null or closes is null or local_start < local_start::date + opens
    or (new.end_at at time zone 'Europe/Istanbul') > local_start::date + closes
    or mod(extract(epoch from (local_start - (local_start::date + opens)))::numeric, 900) <> 0 then
    raise exception 'invalid_booking_working_hours' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.validate_appointment_booking() from public, anon, authenticated;
drop trigger if exists appointments_validate_booking on public.appointments;
create trigger appointments_validate_booking before insert or update on public.appointments
for each row execute function public.validate_appointment_booking();

create table if not exists public.booking_email_challenges (
  id uuid primary key,
  org_id uuid not null references public.organization_profiles(org_id) on delete cascade,
  contact_hash text not null,
  email_hash text not null,
  ip_hash text not null,
  code_hash text not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes'
);
alter table public.booking_email_challenges enable row level security;
revoke all on public.booking_email_challenges from anon, authenticated;
grant all on public.booking_email_challenges to service_role;
create index if not exists booking_email_challenges_ip_idx on public.booking_email_challenges(ip_hash, created_at);
create index if not exists booking_email_challenges_email_idx on public.booking_email_challenges(email_hash, created_at);

create or replace function public.reserve_booking_email_challenge(
  p_id uuid, p_org_id uuid, p_contact_hash text, p_email_hash text, p_ip_hash text, p_code_hash text
) returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('booking_verify_ip:' || p_ip_hash, 0));
  perform pg_advisory_xact_lock(hashtextextended('booking_verify_email:' || p_email_hash, 0));
  if exists (select 1 from public.booking_email_challenges where email_hash = p_email_hash and created_at > now() - interval '1 minute')
    or (select count(*) from public.booking_email_challenges where ip_hash = p_ip_hash and created_at > now() - interval '10 minutes') >= 5
    or (select count(*) from public.booking_email_challenges where email_hash = p_email_hash and created_at > now() - interval '1 hour') >= 5 then
    return false;
  end if;
  insert into public.booking_email_challenges(id, org_id, contact_hash, email_hash, ip_hash, code_hash)
  values (p_id, p_org_id, p_contact_hash, p_email_hash, p_ip_hash, p_code_hash);
  return true;
end;
$$;
revoke all on function public.reserve_booking_email_challenge(uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.reserve_booking_email_challenge(uuid, uuid, text, text, text, text) to service_role;

create or replace function public.create_verified_public_booking(
  p_public_slug text, p_service_id uuid, p_staff_id uuid, p_date date, p_time time,
  p_first_name text, p_last_name text, p_phone text, p_email text, p_notes text,
  p_challenge_id uuid, p_code_hash text, p_contact_hash text, p_ip_hash text,
  p_contact_hashes text[], p_locale text
) returns table (appointment_id uuid, error_code text)
language plpgsql security definer set search_path = public as $$
declare
  org uuid;
  challenge public.booking_email_challenges%rowtype;
  booking record;
  contact text;
begin
  select op.org_id into org from public.organization_profiles op where op.public_slug = p_public_slug;
  select * into challenge from public.booking_email_challenges c where c.id = p_challenge_id for update;
  if org is null or challenge.id is null or challenge.org_id is distinct from org or challenge.contact_hash is distinct from p_contact_hash
    or challenge.consumed_at is not null or challenge.expires_at <= now() or challenge.attempts >= 5 then
    return query select null::uuid, 'verification_failed'::text;
    return;
  end if;
  if challenge.code_hash is distinct from p_code_hash then
    update public.booking_email_challenges set attempts = attempts + 1 where id = challenge.id;
    return query select null::uuid, 'verification_failed'::text;
    return;
  end if;
  -- Serialize matching and success limits across requests, including different IPs.
  foreach contact in array p_contact_hashes loop
    perform pg_advisory_xact_lock(hashtextextended('public_booking_contact:' || contact, 0));
  end loop;
  if exists (select 1 from public.public_booking_attempts a where a.contact_hash = any(p_contact_hashes)
    and a.outcome = 'success' and a.created_at >= now() - interval '30 minutes'
    group by a.contact_hash having count(*) >= 3) then
    return query select null::uuid, 'rate_limit'::text;
    return;
  end if;
  -- A phone number alone is never proof of an existing customer's identity.
  if exists (select 1 from public.clients c where c.org_id = org
    and public.normalize_public_booking_phone(c.phone) = public.normalize_public_booking_phone(p_phone)
    and lower(trim(coalesce(c.email, ''))) <> lower(trim(p_email))) then
    raise exception 'public_booking_contact_conflict' using errcode = 'P0001';
  end if;
  select * into booking from public.create_public_booking(p_public_slug, p_service_id, p_staff_id,
    p_date, p_time, p_first_name, p_last_name, p_phone, p_email, p_notes);
  update public.booking_email_challenges set consumed_at = now() where id = challenge.id;
  insert into public.public_booking_attempts(org_id, ip_hash, contact_hash, outcome)
    select org, p_ip_hash, h, 'success' from unnest(p_contact_hashes) h;
  -- Customer choice does not override the business notification language.
  update public.notification_jobs j set locale = p_locale
    where j.appointment_id = booking.appointment_id and j.org_id = org
      and j.type <> 'business_booking_notification' and p_locale in ('tr', 'en');
  return query select booking.appointment_id::uuid, null::text;
end;
$$;
revoke all on function public.create_verified_public_booking(text, uuid, uuid, date, time, text, text, text, text, text, uuid, text, text, text, text[], text) from public, anon, authenticated;
grant execute on function public.create_verified_public_booking(text, uuid, uuid, date, time, text, text, text, text, text, uuid, text, text, text, text[], text) to service_role;

commit;

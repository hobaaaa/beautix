begin;

-- Let the BEFORE INSERT trigger choose the organization language.
alter table public.notification_jobs alter column locale drop default;
alter table public.notification_jobs add column if not exists claim_token uuid;

create or replace function public.sync_appointment_notification_jobs()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.start_at is not distinct from old.start_at and new.client_id = old.client_id
    and new.end_at = old.end_at and new.staff_id = old.staff_id and new.appointment_type_id = old.appointment_type_id
    and new.status = old.status then return new; end if;
  -- Serialize rescheduling with claim/finalization. Do not edit a mail in flight.
  perform 1 from public.notification_jobs j where j.appointment_id = new.id order by j.id for update;
  if (new.start_at is distinct from old.start_at or new.client_id <> old.client_id
    or new.end_at <> old.end_at or new.staff_id <> old.staff_id or new.appointment_type_id <> old.appointment_type_id)
    and exists (select 1 from public.notification_jobs j where j.appointment_id = new.id and j.status = 'processing') then
    raise exception 'notification_in_progress' using errcode = '55P03';
  end if;
  if new.status <> 'confirmed' then
    update public.notification_jobs set status = 'failed', last_error = 'non_retryable:appointment_not_confirmed', processed_at = now()
      where appointment_id = new.id and status = 'pending';
    return new;
  end if;
  update public.notification_jobs set client_id = new.client_id
    where appointment_id = new.id and status = 'pending';
  update public.notification_jobs set scheduled_for = greatest(now(), new.start_at - interval '24 hours')
    where appointment_id = new.id and type = 'appointment_reminder' and status = 'pending';
  if new.start_at >= now() + interval '24 hours' then
    insert into public.notification_jobs(org_id, appointment_id, client_id, type, status, scheduled_for)
      values (new.org_id, new.id, new.client_id, 'appointment_reminder', 'pending', new.start_at - interval '24 hours')
      on conflict on constraint notification_jobs_appointment_type_unique do nothing;
  end if;
  return new;
end;
$$;
revoke all on function public.sync_appointment_notification_jobs() from public, anon, authenticated;
drop trigger if exists appointments_sync_notification_jobs on public.appointments;
create trigger appointments_sync_notification_jobs after update on public.appointments
for each row execute function public.sync_appointment_notification_jobs();

drop function public.claim_due_notification_jobs(integer);
create function public.claim_due_notification_jobs(batch_size integer default 5)
returns setof public.notification_jobs language plpgsql security definer set search_path = public as $$
declare
  expired public.notification_jobs%rowtype;
begin
  -- Unknown send outcomes are closed, not resent: provider delivery may have happened.
  for expired in
    select j.* from public.notification_jobs j
    where j.status = 'processing' and j.updated_at < now() - interval '10 minutes'
    order by j.updated_at limit 50 for update skip locked
  loop
    update public.notification_jobs j set status = 'failed', processed_at = now(),
      last_error = 'non_retryable:worker_interrupted', attempt_count = j.attempt_count + 1, claim_token = null
      where j.id = expired.id;
    begin
      insert into public.notification_logs(org_id, notification_job_id, appointment_id, client_id, type, channel, provider, status, attempt_number, error_message)
      values (expired.org_id, expired.id, expired.appointment_id, expired.client_id, expired.type,
        'email', 'resend', 'failed', expired.attempt_count + 1, 'non_retryable:worker_interrupted');
    exception when others then
      raise warning 'notification_recovery_log_insert_failed';
    end;
  end loop;

  delete from public.booking_email_challenges where expires_at < now() - interval '1 day';
  return query
  with due as (
    select j.id from public.notification_jobs j
    where j.status = 'pending' and j.scheduled_for <= now() and j.attempt_count < 2
    order by j.scheduled_for, j.created_at limit least(greatest(coalesce(batch_size, 5), 1), 50)
    for update skip locked
  )
  update public.notification_jobs j set status = 'processing', updated_at = now(), claim_token = gen_random_uuid()
    from due where j.id = due.id returning j.*;
end;
$$;
revoke all on function public.claim_due_notification_jobs(integer) from public, anon, authenticated;
grant execute on function public.claim_due_notification_jobs(integer) to service_role;

create or replace function public.finish_notification_job(
  p_job_id uuid, p_claim_token uuid, p_outcome text,
  p_error text default null, p_recipient text default null, p_provider_message_id text default null
) returns text language plpgsql security definer set search_path = public as $$
declare
  job public.notification_jobs%rowtype;
  next_status text;
begin
  if p_outcome not in ('sent', 'failed', 'skipped') or p_outcome is null then
    raise exception 'invalid_notification_outcome';
  end if;
  select * into job from public.notification_jobs where id = p_job_id for update;
  if job.id is null or job.status <> 'processing' or job.claim_token is distinct from p_claim_token or p_claim_token is null then
    raise exception 'notification_lease_lost';
  end if;
  next_status := case when p_outcome = 'sent' then 'sent'
    when p_outcome = 'failed' and coalesce(p_error, '') not like 'non_retryable:%' and job.attempt_count + 1 < 2 then 'pending'
    else 'failed' end;
  update public.notification_jobs set status = next_status,
    attempt_count = job.attempt_count + 1,
    processed_at = case when next_status = 'pending' then null else now() end,
    scheduled_for = case when next_status = 'pending' then now() + interval '5 minutes' else scheduled_for end,
    last_error = case when next_status = 'sent' then null else left(p_error, 500) end,
    claim_token = null
  where id = job.id;
  begin
    insert into public.notification_logs(org_id, notification_job_id, appointment_id, client_id, type, channel, provider, status, attempt_number, recipient, provider_message_id, error_message)
    values(job.org_id, job.id, job.appointment_id, job.client_id, job.type, 'email', 'resend', p_outcome,
      job.attempt_count + 1, p_recipient, p_provider_message_id, case when p_outcome = 'sent' then null else left(p_error, 500) end);
  exception when others then
    raise warning 'notification_log_insert_failed';
  end;
  return next_status;
end;
$$;
revoke all on function public.finish_notification_job(uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.finish_notification_job(uuid, uuid, text, text, text, text) to service_role;

commit;

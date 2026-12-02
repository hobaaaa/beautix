// Uses an explicitly supplied PGlite module; never connects to a Supabase project.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

if (!process.argv[2]) throw new Error("Pass the absolute path to a temporary PGlite dist/index.js installation.");
const { PGlite } = await import(pathToFileURL(process.argv[2]).href);
const { btree_gist } = await import(new URL("./contrib/btree_gist.js", pathToFileURL(process.argv[2])).href);
const db = new PGlite({ extensions: { btree_gist } });
const sql = async (text, params) => (await db.query(text, params)).rows;
let assertions = 0;
async function rejects(text, pattern) {
  await assert.rejects(sql(text), pattern);
  assertions++;
}
const migration = async name => db.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8"));

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create type appointment_status as enum ('confirmed','cancelled','completed','no_show');
    create table organization_profiles(org_id uuid primary key, name text, public_slug text unique);
    create table clients(id uuid primary key default gen_random_uuid(), org_id uuid, user_id uuid, name text, first_name text, last_name text,
      phone text, email text, address text, notes text, birth_date date, is_active boolean, created_at timestamptz default now());
    create table appointment_types(id uuid primary key, org_id uuid, duration_minutes integer, is_active boolean);
    create table staff(id uuid primary key, org_id uuid, is_active boolean);
    create table staff_appointment_types(staff_id uuid, appointment_type_id uuid);
    create table working_hours(org_id uuid, day_of_week integer, start_time time, end_time time);
    create table appointments(id uuid primary key default gen_random_uuid(), org_id uuid, client_id uuid, appointment_type_id uuid,
      staff_id uuid, start_at timestamptz, end_at timestamptz, status appointment_status, notes text);
    create extension btree_gist;
    alter table appointments add constraint appointments_no_overlap_by_staff exclude using gist
      (staff_id with =, tstzrange(start_at,end_at,'[)') with &&) where (status <> 'cancelled');
    create table notification_jobs(id uuid primary key default gen_random_uuid(), org_id uuid, appointment_id uuid, client_id uuid, type text,
      status text, scheduled_for timestamptz, attempt_count integer default 0, last_error text, processed_at timestamptz,
      created_at timestamptz default now(), updated_at timestamptz default now(),
      constraint notification_jobs_appointment_type_unique unique(appointment_id,type));
    create table notification_logs(id uuid default gen_random_uuid(), org_id uuid, notification_job_id uuid, appointment_id uuid,
      client_id uuid, type text, channel text, provider text, status text, attempt_number integer,
      recipient text, provider_message_id text, error_message text, created_at timestamptz default now());
  `);
  await migration("20260718_public_booking_create.sql");
  await migration("20260721_public_booking_create_conflict_fix.sql");
  await migration("20260718_public_booking_rate_limit.sql");
  await migration("20260722_email_localization.sql");
  await migration("20261202_booking_security.sql");
  await migration("20261202_notification_reliability.sql");
  // Both patches can be applied again without destroying data.
  await migration("20261202_booking_security.sql");
  await migration("20261202_notification_reliability.sql");
  const [{ id: org }] = await sql("select gen_random_uuid() as id");
  const [{ id: service }] = await sql("select gen_random_uuid() as id");
  const [{ id: staff }] = await sql("select gen_random_uuid() as id");
  await sql("insert into organization_profiles(org_id,name,public_slug,default_locale) values($1,'Test','test','en')", [org]);
  await sql("insert into appointment_types values($1,$2,30,true)", [service, org]);
  await sql("insert into staff values($1,$2,true)", [staff, org]);
  await sql("insert into staff_appointment_types values($1,$2)", [staff, service]);
  await sql("insert into working_hours select $1,n,'09:00','18:00' from generate_series(1,7) n", [org]);
  const [{ date }] = await sql("select (current_date + 7)::text as date");
  const [{ id: challenge }] = await sql("select gen_random_uuid() as id");
  assert.equal((await sql("select reserve_booking_email_challenge($1,$2,'contact','email','ip','code') as ok", [challenge, org]))[0].ok, true);
  assert.equal((await sql("select reserve_booking_email_challenge(gen_random_uuid(),$1,'contact','email','ip','code') as ok", [org]))[0].ok, false);
  const args = ["test", service, staff, date, "10:00", "Test", "Guest", "+905550000001", "guest@example.invalid", "", challenge, "code", "contact", "ip", ["email-hash", "phone-hash"], "tr"];
  const call = "select * from create_verified_public_booking(" + args.map((_, i) => `$${i + 1}`).join(",") + ")";
  const wrong = [...args]; wrong[11] = "wrong";
  assert.equal((await sql(call, wrong))[0].error_code, "verification_failed");
  assert.equal((await sql("select attempts from booking_email_challenges where id=$1", [challenge]))[0].attempts, 1);
  const [booking] = await sql(call, args);
  assert.ok(booking.appointment_id);
  assert.equal((await sql(call, args))[0].error_code, "verification_failed");
  assert.equal((await sql("select locale from notification_jobs where type='business_booking_notification'"))[0].locale, "en");
  assert.equal((await sql("select locale from notification_jobs where type='booking_confirmation'"))[0].locale, "tr");
  assert.equal((await sql("select count(*)::int as n from public_booking_attempts where outcome='success'"))[0].n, 2);
  const [{ id: secondChallenge }] = await sql("insert into booking_email_challenges(id,org_id,contact_hash,email_hash,ip_hash,code_hash) values(gen_random_uuid(),$1,'contact','email2','ip2','code') returning id", [org]);
  const nextArgs = [...args]; nextArgs[10] = secondChallenge; nextArgs[4] = "12:00";
  const changedContact = [...nextArgs]; changedContact[12] = "changed-contact";
  assert.equal((await sql(call, changedContact))[0].error_code, "verification_failed");
  const phoneOnly = [...nextArgs]; phoneOnly[8] = "other@example.invalid";
  await assert.rejects(sql(call, phoneOnly), /public_booking_contact_conflict/);
  assert.equal((await sql("select count(*)::int as n from appointments"))[0].n, 1);
  const wrongCode = [...nextArgs]; wrongCode[11] = null;
  for (let i = 0; i < 5; i++) assert.equal((await sql(call, wrongCode))[0].error_code, "verification_failed");
  assert.equal((await sql(call, nextArgs))[0].error_code, "verification_failed");
  const [{ id: expiredChallenge }] = await sql("insert into booking_email_challenges(id,org_id,contact_hash,email_hash,ip_hash,code_hash,expires_at) values(gen_random_uuid(),$1,'contact','email3','ip3','code',now()-interval '1 minute') returning id", [org]);
  nextArgs[10] = expiredChallenge;
  assert.equal((await sql(call, nextArgs))[0].error_code, "verification_failed");
  const [{ client_id: client }] = await sql("select client_id from appointments where id=$1", [booking.appointment_id]);
  const insert = (start, end) => `insert into appointments(org_id,client_id,appointment_type_id,staff_id,start_at,end_at,status) values('${org}','${client}','${service}','${staff}','${start}','${end}','confirmed')`;
  await rejects(insert(`${date} 10:15+03`, `${date} 10:45+03`), /appointments_no_overlap_by_staff/);
  await rejects(insert(`${date} 08:00+03`, `${date} 08:30+03`), /invalid_booking_working_hours/);
  await rejects(insert(`${date} 11:00+03`, `${date} 12:00+03`), /invalid_booking_window/);
  await rejects(insert(`${date} 11:07+03`, `${date} 11:37+03`), /invalid_booking_working_hours/);
  await rejects(insert("2020-01-01 10:00+03", "2020-01-01 10:30+03"), /invalid_booking_window/);
  await sql("update appointments set start_at=start_at+interval '1 day',end_at=end_at+interval '1 day' where id=$1", [booking.appointment_id]);
  assert.equal((await sql("select j.scheduled_for = a.start_at - interval '24 hours' as ok from notification_jobs j join appointments a on a.id=j.appointment_id where j.type='appointment_reminder'"))[0].ok, true);
  const [job] = await sql("select * from claim_due_notification_jobs(1)");
  await assert.rejects(sql("update appointments set start_at=start_at+interval '1 day',end_at=end_at+interval '1 day' where id=$1", [booking.appointment_id]), /notification_in_progress/);
  await rejects(`select finish_notification_job('${job.id}',gen_random_uuid(),'sent')`, /notification_lease_lost/);
  assert.equal((await sql("select finish_notification_job($1,$2,'failed','resend_http_error:503') as state", [job.id, job.claim_token]))[0].state, "pending");
  await sql("update notification_jobs set scheduled_for=now()-interval '1 minute' where id=$1", [job.id]);
  const jobs = await sql("select * from claim_due_notification_jobs(50)");
  const retry = jobs.find(j => j.id === job.id);
  assert.equal((await sql("select finish_notification_job($1,$2,'failed','resend_http_error:503') as state", [retry.id, retry.claim_token]))[0].state, "failed");
  assert.deepEqual((await sql("select attempt_number from notification_logs where notification_job_id=$1 order by attempt_number", [job.id])).map(j => j.attempt_number), [1,2]);
  const other = jobs.find(j => j.id !== job.id);
  await sql("update notification_jobs set updated_at=now()-interval '11 minutes' where id=$1", [other.id]);
  await sql("select * from claim_due_notification_jobs(1)");
  assert.equal((await sql("select last_error from notification_jobs where id=$1", [other.id]))[0].last_error, "non_retryable:worker_interrupted");
  assert.equal((await sql("select has_function_privilege('anon','create_public_booking(text,uuid,uuid,date,time,text,text,text,text,text)','execute') as allowed"))[0].allowed, false);
  assert.equal((await sql("select has_table_privilege('authenticated','booking_email_challenges','select') as allowed"))[0].allowed, false);
  // Failed audit insert must not revert a successfully persisted send.
  await sql("update notification_jobs set scheduled_for=now() where type='appointment_reminder'");
  const [lastJob] = await sql("select * from claim_due_notification_jobs(1)");
  await sql("alter table notification_logs add constraint reject_sent_for_test check (status <> 'sent')");
  assert.equal((await sql("select finish_notification_job($1,$2,'sent',null,null,'test-provider-id') as state", [lastJob.id,lastJob.claim_token]))[0].state, "sent");
  assert.equal((await sql("select status from notification_jobs where id=$1", [lastJob.id]))[0].status, "sent");
  console.log(`Security migration tests passed (${assertions} rejection cases plus verification, replay, locale, reschedule, retry, recovery and grants).`);
} finally {
  await db.close();
}

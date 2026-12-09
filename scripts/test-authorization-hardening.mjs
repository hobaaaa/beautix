// Runs only against an explicitly supplied temporary PGlite module.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

if (!process.argv[2]) {
  throw new Error("Pass the absolute path to a temporary PGlite dist/index.js installation.");
}

const moduleUrl = pathToFileURL(process.argv[2]);
const { PGlite } = await import(moduleUrl.href);
const { btree_gist } = await import(new URL("./contrib/btree_gist.js", moduleUrl).href);
const db = new PGlite({ extensions: { btree_gist } });
const sql = async (statement, params = []) => (await db.query(statement, params)).rows;
let assertions = 0;

async function asRole(role, userId, statement, params = [], email = "customer-a@example.invalid") {
  await db.exec("reset role");
  await db.exec("reset session authorization");
  await db.exec(`set session authorization ${role}`);
  await sql("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ""]);
  await sql("select set_config('request.jwt.claim.role', $1, false)", [role]);
  await sql("select set_config('request.jwt.claim.email', $1, false)", [email]);
  try {
    return await sql(statement, params);
  } finally {
    await db.exec("reset role");
    await db.exec("reset session authorization");
  }
}

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    grant usage on schema public, auth to anon, authenticated, service_role;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create function auth.role() returns text language sql stable as $$
      select nullif(current_setting('request.jwt.claim.role', true), '')
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select jsonb_build_object('email', nullif(current_setting('request.jwt.claim.email', true), ''))
    $$;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
    grant execute on function auth.uid(), auth.role(), auth.jwt() to anon, authenticated, service_role;
    create type public.appointment_status as enum ('confirmed','cancelled','pending','completed','no_show');
    create table public.org_members(org_id uuid not null, user_id uuid not null, primary key(org_id,user_id));
    create table public.organization_profiles(org_id uuid primary key, name text);
    create table public.clients(
      id uuid primary key default gen_random_uuid(), org_id uuid not null, user_id uuid,
      name text not null, first_name text not null, last_name text not null, phone text, email text,
      address text, notes text, birth_date date, is_active boolean not null default true,
      created_at timestamptz not null default now()
    );
    create table public.appointment_types(id uuid primary key, org_id uuid not null, duration_minutes integer, is_active boolean);
    create table public.staff(id uuid primary key, org_id uuid not null, is_active boolean);
    create table public.staff_appointment_types(staff_id uuid, appointment_type_id uuid);
    create table public.working_hours(org_id uuid, day_of_week integer, start_time time, end_time time);
    alter table public.appointment_types enable row level security;
    alter table public.staff enable row level security;
    alter table public.staff_appointment_types enable row level security;
    create policy appointment_types_customer_select_org on public.appointment_types for select to authenticated
      using (exists(select 1 from public.clients c where c.org_id=appointment_types.org_id and c.user_id=auth.uid()));
    create policy staff_customer_select_org on public.staff for select to authenticated
      using (exists(select 1 from public.clients c where c.org_id=staff.org_id and c.user_id=auth.uid()));
    create policy staff_appointment_types_customer_select_org on public.staff_appointment_types for select to authenticated
      using (exists(select 1 from public.staff s join public.clients c on c.org_id=s.org_id
        where s.id=staff_appointment_types.staff_id and c.user_id=auth.uid()));
    create table public.appointments(
      id uuid primary key default gen_random_uuid(), org_id uuid not null, client_id uuid not null,
      appointment_type_id uuid not null, staff_id uuid not null, start_at timestamptz not null,
      end_at timestamptz not null, status public.appointment_status not null,
      notes text, created_at timestamptz not null default now()
    );
    create extension btree_gist;
    alter table public.appointments add constraint appointments_no_overlap_by_staff
      exclude using gist (staff_id with =, tstzrange(start_at,end_at,'[)') with &&)
      where (status <> 'cancelled');
    create table public.notification_jobs(
      id uuid primary key default gen_random_uuid(), org_id uuid not null, appointment_id uuid not null,
      client_id uuid not null, type text not null, status text not null, scheduled_for timestamptz not null,
      attempt_count integer not null default 0, last_error text, processed_at timestamptz,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
      constraint notification_jobs_appointment_type_unique unique(appointment_id,type)
    );
    create function public.sync_appointment_notification_jobs() returns trigger
      language plpgsql as $$ begin return new; end $$;
    create trigger appointments_sync_notification_jobs after update on public.appointments
      for each row execute function public.sync_appointment_notification_jobs();
    create function public.cancel_customer_appointment(p_appointment_id uuid, p_org_id uuid)
      returns text language plpgsql security definer set search_path=public as $$
      declare updated_id uuid; begin
        if auth.uid() is null then return 'unauthenticated'; end if;
        update public.appointments a set status='cancelled'
        where a.id=p_appointment_id and a.org_id=p_org_id and a.status='confirmed' and a.start_at>now()
          and exists(select 1 from public.clients c where c.id=a.client_id and c.org_id=a.org_id
            and c.user_id=auth.uid() and c.is_active)
        returning a.id into updated_id;
        if updated_id is null then return 'not_cancelled'; end if;
        return 'cancelled';
      end $$;
    create function public.is_org_member(_org_id uuid) returns boolean language sql stable security definer
      set search_path=public as $$ select exists(select 1 from public.org_members where org_id=_org_id and user_id=auth.uid()) $$;
    create policy appointments_member_all on public.appointments for all to authenticated
      using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
    create policy appointments_customer_insert on public.appointments for insert to authenticated
      with check (exists(select 1 from public.clients c where c.id=client_id and c.user_id=auth.uid()));
    create policy appointments_customer_read on public.appointments for select to authenticated
      using (exists(select 1 from public.clients c where c.id=client_id and c.user_id=auth.uid()));
    create policy appointments_customer_cancel on public.appointments for update to authenticated
      using (exists(select 1 from public.clients c where c.id=client_id and c.user_id=auth.uid()))
      with check (status in ('cancelled','confirmed','pending','completed','no_show'));
    create policy clients_member_all on public.clients for all to authenticated
      using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
    create policy clients_customer_select_own on public.clients for select to authenticated using(user_id=auth.uid());
    create policy clients_self_update on public.clients for update to authenticated
      using (user_id=auth.uid()) with check (user_id=auth.uid());
    alter table public.org_members enable row level security;
    alter table public.clients enable row level security;
    alter table public.appointments enable row level security;
    grant select, insert, update, delete on public.org_members, public.clients, public.appointments to authenticated;
    grant select, insert, update, delete on public.org_members, public.clients, public.appointments to anon;
    grant select, insert, update, delete on public.org_members, public.clients, public.appointments,
      public.appointment_types, public.staff, public.staff_appointment_types, public.working_hours,
      public.organization_profiles, public.notification_jobs to service_role;
    grant select on public.appointment_types, public.staff, public.staff_appointment_types to authenticated;
  `);

  const [orgA, orgB, adminA, customerA, customerB, serviceA, serviceB, staffA, staffB, clientA, clientB, appointmentId] =
    (await sql("select array_agg(gen_random_uuid()) as ids")).at(0).ids;
  await sql("insert into public.org_members values ($1,$2)", [orgA, adminA]);
  await sql("insert into public.organization_profiles values($1,'Org A'),($2,'Org B')", [orgA, orgB]);
  await sql("insert into auth.users(id,email,email_confirmed_at) values($1,'customer-a@example.invalid',now()),($2,'customer-b@example.invalid',now())", [customerA, customerB]);
  await sql("insert into public.clients(id,org_id,user_id,name,first_name,last_name,email) values($1,$2,$3,'A customer','A','Customer','customer-a@example.invalid'),($4,$5,$6,'B customer','B','Customer','customer-b@example.invalid')",
    [clientA, orgA, customerA, clientB, orgB, customerB]);
  await sql("insert into public.appointment_types values($1,$2,30,true),($3,$4,30,true)", [serviceA, orgA, serviceB, orgB]);
  await sql("insert into public.staff values($1,$2,true),($3,$4,true)", [staffA, orgA, staffB, orgB]);
  await sql("insert into public.staff_appointment_types values($1,$2),($3,$4)", [staffA, serviceA, staffB, serviceB]);
  await sql("insert into public.working_hours values($1,1,'09:00','18:00')", [orgA]);
  await sql("insert into public.appointments(id,org_id,client_id,appointment_type_id,staff_id,start_at,end_at,status) values($1,$2,$3,$4,$5,now()-interval '2 days',now()-interval '2 days'+interval '30 minutes','confirmed')",
    [appointmentId, orgB, clientB, serviceB, staffB]);

  const migrationPath = new URL("../supabase/migrations/20261209_database_authorization_hardening.sql", import.meta.url);
  await db.exec(await readFile(migrationPath, "utf8"));
  const [helperParameter] = await sql("select proargnames from pg_proc where oid='public.is_org_member(uuid)'::regprocedure");
  assert.deepEqual(helperParameter.proargnames, ["_org_id"]);
  assertions++;

  assert.equal((await asRole("authenticated", customerA,
    "select count(*)::int as count from public.appointments where id=$1", [appointmentId]))[0].count, 0);
  assertions++;
  assert.equal((await asRole("authenticated", customerB,
    "select count(*)::int as count from public.appointments where id=$1", [appointmentId]))[0].count, 1);
  assertions++;

  const validInsert = `insert into public.appointments(org_id,client_id,appointment_type_id,staff_id,start_at,end_at,status,notes)
    values($1,$2,$3,$4,now()+interval '3 days',now()+interval '3 days 30 minutes','confirmed',null) returning id`;
  const created = await asRole("authenticated", customerA, validInsert, [orgA, clientA, serviceA, staffA]);
  assert.ok(created[0].id);
  assertions++;
  assert.equal((await asRole("authenticated", customerA,
    "select count(*)::int as count from public.appointments where id=$1", [created[0].id]))[0].count, 1);
  assertions++;
  await rejectsAsRole("authenticated", customerA, validInsert, [orgA, clientA, serviceA, staffA], /appointments_no_overlap_by_staff/);

  await rejectsAsRole("authenticated", customerA,
    validInsert.replace("'confirmed',null", "'completed',null"), [orgA, clientA, serviceA, staffA], /customer_appointment_insert_not_authorized|row-level security/);
  await rejectsAsRole("authenticated", customerA, validInsert, [orgA, clientA, serviceB, staffA], /customer_appointment_relationship_not_authorized|row-level security/);
  await rejectsAsRole("authenticated", customerA, validInsert, [orgA, clientB, serviceA, staffA], /customer_appointment_insert_not_authorized|row-level security/);
  await rejectsAsRole("authenticated", customerA,
    validInsert.replace("'confirmed',null", "'confirmed','private note'"), [orgA, clientA, serviceA, staffA], /customer_appointment_insert_not_authorized|row-level security/);
  const [spoofedInsert] = await asRole("authenticated", customerA,
    `insert into public.appointments(id,org_id,client_id,appointment_type_id,staff_id,start_at,end_at,status,notes,created_at)
     values('00000000-0000-4000-8000-000000000001',$1,$2,$3,$4,now()+interval '6 days',now()+interval '6 days 30 minutes','confirmed',null,'2000-01-01')
     returning id,created_at`, [orgA, clientA, serviceA, staffA]);
  assert.notEqual(spoofedInsert.id, "00000000-0000-4000-8000-000000000001");
  assert.ok(new Date(spoofedInsert.created_at).getUTCFullYear() >= new Date().getUTCFullYear());
  assertions += 2;

  await asRole("authenticated", customerA,
    "update public.appointments set status='cancelled' where id=$1", [created[0].id]);
  assertions++;
  await asRole("service_role", null,
    "update public.appointments set status='confirmed' where id=$1", [created[0].id]);
  await rejectsAsRole("authenticated", customerA,
    "update public.appointments set status='no_show' where id=$1", [created[0].id], /customer_appointment_update_not_authorized|row-level security/);
  await rejectsAsRole("authenticated", customerA,
    "update public.appointments set status='cancelled', notes='altered' where id=$1", [created[0].id], /customer_appointment_update_not_authorized/);
  await rejectsAsRole("authenticated", customerA,
    "update public.appointments set status='cancelled', client_id=$2 where id=$1", [created[0].id, clientB], /row-level security/);
  await rejectsAsRole("authenticated", customerA,
    "update public.appointments set org_id=$2 where id=$1", [created[0].id, orgB], /appointment_tenant_immutable/);

  const [cancelTarget] = await asRole("authenticated", customerA, validInsert, [orgA, clientA, serviceA, staffA]);
  await asRole("service_role", null,
    "insert into public.notification_jobs(org_id,appointment_id,client_id,type,status,scheduled_for) values($1,$2,$3,'booking_confirmation','pending',now())",
    [orgA, cancelTarget.id, clientA]);
  assert.equal((await asRole("authenticated", customerA,
    "select public.cancel_customer_appointment($1,$2) as result", [cancelTarget.id, orgA]))[0].result, "cancelled");
  assert.equal((await sql("select status::text from public.appointments where id=$1", [cancelTarget.id]))[0].status, "cancelled");
  const [cancelledJob] = await sql("select status,last_error from public.notification_jobs where appointment_id=$1", [cancelTarget.id]);
  assert.equal(cancelledJob.status, "failed");
  assert.equal(cancelledJob.last_error, "non_retryable:appointment_not_confirmed");
  assertions += 4;

  assert.equal((await asRole("authenticated", customerA,
    "update public.clients set notes='changed' where id=$1 returning id", [clientA])).length, 0);
  assertions++;
  assert.equal((await asRole("authenticated", customerA,
    "select count(*)::int as count from public.clients where id=$1", [clientA]))[0].count, 0);
  assertions++;
  assert.equal((await asRole("authenticated", adminA,
    "select count(*)::int as count from public.clients where id=$1 and notes is null", [clientA]))[0].count, 1);
  assertions++;
  assert.equal((await asRole("authenticated", customerA,
    "select count(*)::int as count from public.appointment_types where org_id=$1 and is_active", [orgA]))[0].count, 1);
  assert.equal((await asRole("authenticated", customerA,
    "select count(*)::int as count from public.staff_appointment_types where staff_id=$1", [staffA]))[0].count, 1);
  assertions += 2;
  assert.equal((await asRole("authenticated", customerA,
    "update public.clients set first_name='Changed' where id=$1 returning id", [clientA])).length, 0);
  assertions++;
  assert.equal((await asRole("authenticated", customerA,
    "update public.clients set org_id=$2 where id=$1 returning id", [clientA, orgB])).length, 0);
  assertions++;
  await rejectsAsRole("authenticated", customerA,
    "update public.clients set user_id=$2 where id=$1", [clientA, customerB], /row-level security/);
  const inactiveClient = (await asRole("service_role", null,
    "insert into public.clients(org_id,user_id,name,first_name,last_name,email,is_active) values($1,$2,'Inactive','In','Active','customer-a@example.invalid',false) returning id", [orgA, customerA]))[0].id;
  const [reactivation] = await asRole("authenticated", customerA,
    "update public.clients set is_active=true where id=$1 returning id", [inactiveClient]);
  assert.equal(reactivation, undefined);
  assertions++;
  const [verifiedUser, verifiedSingleUser, unverifiedUser, emptyEmailUser] = (await sql("select gen_random_uuid() as id union all select gen_random_uuid() union all select gen_random_uuid() union all select gen_random_uuid()" )).map(row => row.id);
  await sql("insert into auth.users(id,email,email_confirmed_at) values($1,'verified@example.invalid',now()),($2,'single@example.invalid',now()),($3,'unverified@example.invalid',null),($4,'',now())", [verifiedUser, verifiedSingleUser, unverifiedUser, emptyEmailUser]);
  const insertedClients = await asRole("service_role", null,
    "insert into public.clients(org_id,name,first_name,last_name,email) values($1,'Verified','V','User','verified@example.invalid'),($1,'Single','S','User','single@example.invalid'),($1,'Unverified','U','User','unverified@example.invalid'),($1,'Empty','E','User','') returning id,email", [orgA]);
  const verifiedClient = insertedClients.find(row => row.email === "verified@example.invalid");
  const verifiedSingleClient = insertedClients.find(row => row.email === "single@example.invalid");
  const unverifiedClient = insertedClients.find(row => row.email === "unverified@example.invalid");
  const emptyEmailClient = insertedClients.find(row => row.email === "");
  const verifiedLink = await asRole("authenticated", verifiedUser,
    "select * from public.link_customer_clients()", [], "verified@example.invalid");
  assert.equal(verifiedLink.length, 1);
  assert.equal((await sql("select user_id from public.clients where id=$1", [verifiedClient.id]))[0].user_id, verifiedUser);
  assertions += 2;
  assert.equal((await asRole("authenticated", verifiedSingleUser,
    "select public.link_customer_client($1) as result", [orgA], "single@example.invalid"))[0].result, "linked");
  assert.equal((await sql("select user_id from public.clients where id=$1", [verifiedSingleClient.id]))[0].user_id, verifiedSingleUser);
  assertions += 2;
  const unverifiedLink = await asRole("authenticated", unverifiedUser,
    "select * from public.link_customer_clients()", [], "unverified@example.invalid");
  assert.equal(unverifiedLink.length, 0);
  assert.equal((await sql("select user_id from public.clients where id=$1", [unverifiedClient.id]))[0].user_id, null);
  assertions += 2;
  assert.equal((await asRole("authenticated", emptyEmailUser,
    "select * from public.link_customer_clients()", [], "" )).length, 0);
  assert.equal((await sql("select user_id from public.clients where id=$1", [emptyEmailClient.id]))[0].user_id, null);
  assertions += 2;
  assert.equal((await asRole("authenticated", unverifiedUser,
    "select public.link_customer_client($1) as result", [orgA], "unverified@example.invalid"))[0].result, "email_unverified");
  assertions++;

  await asRole("authenticated", adminA,
    "update public.appointments set status='no_show' where id=$1", [created[0].id]);
  assertions++;
  await asRole("authenticated", adminA,
    "update public.clients set notes='admin edit', is_active=false where id=$1", [clientA]);
  assertions++;
  await rejectsAsRole("authenticated", adminA,
    "update public.appointments set org_id=$2 where id=$1", [created[0].id, orgB], /appointment_tenant_immutable/);

  const anonRead = await asRole("anon", null,
    "select count(*)::int as count from public.appointments");
  assert.equal(anonRead[0].count, 0);
  assertions++;
  const [membershipGrant] = await sql("select has_function_privilege('anon','public.is_org_member(uuid)','execute') as anon_exec, has_function_privilege('authenticated','public.is_org_member(uuid)','execute') as auth_exec");
  assert.equal(membershipGrant.anon_exec, false);
  assert.equal(membershipGrant.auth_exec, true);
  assertions += 2;

  const mismatchAppointment = (await asRole("service_role", null,
    "insert into public.appointments(org_id,client_id,appointment_type_id,staff_id,start_at,end_at,status) values($1,$2,$3,$4,now()+interval '4 days',now()+interval '4 days 30 minutes','confirmed') returning id",
    [orgA, clientA, serviceA, staffA]))[0].id;
  await asRole("service_role", null,
    "update public.appointments set start_at=now()+interval '5 days', end_at=now()+interval '5 days 30 minutes' where id=$1",
    [mismatchAppointment]);
  const [reminderCheck] = await sql("select count(*)::int as count from public.notification_jobs where appointment_id=$1 and org_id=$2 and type='appointment_reminder' and scheduled_for > now()", [mismatchAppointment, orgA]);
  assert.equal(reminderCheck.count, 1);
  assertions++;
  await asRole("service_role", null,
    "insert into public.notification_jobs(org_id,appointment_id,client_id,type,status,scheduled_for) values($1,$2,$3,'booking_confirmation','pending',now())",
    [orgB, mismatchAppointment, clientA]);
  await rejectsAsRole("service_role", null,
    "update public.appointments set status='completed' where id=$1", [mismatchAppointment], /notification_tenant_mismatch/);

  await rejectsAsRole("postgres", null,
    "insert into public.appointments(org_id,client_id,appointment_type_id,staff_id,start_at,end_at,status) values($1,$2,$3,$4,now()+interval '9 days',now()+interval '9 days 30 minutes','confirmed')",
    [orgA, clientA, serviceB, staffA], /appointment_tenant_relationship_mismatch/);

  const serviceRoleBooking = await asRole("service_role", null,
    "insert into public.appointments(org_id,client_id,appointment_type_id,staff_id,start_at,end_at,status) values($1,$2,$3,$4,now()+interval '10 days',now()+interval '10 days 30 minutes','confirmed') returning id",
    [orgA, clientA, serviceA, staffA]);
  assert.ok(serviceRoleBooking[0].id);
  assertions++;

  console.log(`Authorization hardening tests passed (${assertions} assertions; synthetic org A/B; no external database).`);
} finally {
  await db.close();
}

async function rejectsAsRole(role, userId, statement, params, pattern) {
  await db.exec("reset role");
  await db.exec("reset session authorization");
  await db.exec(`set session authorization ${role}`);
  await sql("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ""]);
  await sql("select set_config('request.jwt.claim.role', $1, false)", [role]);
  await sql("select set_config('request.jwt.claim.email', 'customer-a@example.invalid', false)");
  try {
    await assert.rejects(sql(statement, params), pattern);
    assertions++;
  } finally {
    await db.exec("reset role");
    await db.exec("reset session authorization");
  }
}

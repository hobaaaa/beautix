-- READ ONLY. Run in Supabase SQL Editor against staging first.
-- No data is changed and no customer values are selected. Privilege booleans
-- report SQL grants; interpret them together with the effective RLS policies.

select 'table_rls' as check_name,
       c.relname as object_name,
       c.relrowsecurity as rls_enabled,
       c.relforcerowsecurity as force_rls
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('appointments', 'clients', 'notification_jobs', 'appointment_types', 'staff', 'staff_appointment_types', 'working_hours', 'organization_profiles')
order by c.relname;

select 'table_owners' as check_name,
       c.oid::regclass as table_name,
       owner_role.rolname as owner,
       has_table_privilege(role_name::name, c.oid, 'SELECT') as effective_select,
       has_table_privilege(role_name::name, c.oid, 'INSERT') as effective_insert,
       has_table_privilege(role_name::name, c.oid, 'UPDATE') as effective_update,
       has_table_privilege(role_name::name, c.oid, 'DELETE') as effective_delete,
       has_any_column_privilege(role_name::name, c.oid, 'SELECT') as effective_any_column_select,
       case when c.relname = 'clients'
         then has_column_privilege(role_name::name, c.oid, 'notes', 'SELECT')
         else null
       end as has_sql_select_privilege_on_client_notes
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join pg_roles owner_role on owner_role.oid = c.relowner
cross join (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name)
where n.nspname = 'public'
  and c.relname in ('appointments', 'clients', 'notification_jobs', 'appointment_types', 'staff', 'staff_appointment_types', 'working_hours', 'organization_profiles')
order by c.relname, role_name;

select 'policies' as check_name,
       schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('appointments', 'clients', 'appointment_types', 'staff', 'staff_appointment_types', 'working_hours', 'organization_profiles')
order by tablename, policyname;

select 'column_grants' as check_name,
       table_name, column_name, privilege_type, grantee
from information_schema.column_privileges
where table_schema = 'public'
  and table_name in ('appointments', 'clients', 'appointment_types', 'staff', 'staff_appointment_types', 'working_hours', 'organization_profiles')
  and grantee in ('anon', 'authenticated')
  and privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
order by table_name, grantee, privilege_type, column_name;

select 'membership_helper' as check_name,
       p.oid::regprocedure as function_name,
       owner_role.rolname as owner,
       p.prosecdef as security_definer,
       p.provolatile as volatility,
       p.proconfig as function_settings,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute,
       pg_get_functiondef(p.oid) as definition
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
join pg_roles owner_role on owner_role.oid = p.proowner
where n.nspname = 'public' and p.proname = 'is_org_member';

select 'security_function_ownership_and_execute' as check_name,
       p.oid::regprocedure as function_name,
       owner_role.rolname as owner,
       p.prosecdef as security_definer,
       p.proconfig as function_settings,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
join pg_roles owner_role on owner_role.oid = p.proowner
where n.nspname = 'public'
  and p.proname in (
    'link_customer_client', 'link_customer_clients', 'cancel_customer_appointment',
    'is_customer_in_org', 'is_customer_client', 'is_valid_customer_booking',
    'guard_client_authorization_fields', 'guard_appointment_authorization_fields',
    'sync_appointment_notification_jobs', 'claim_due_notification_jobs',
    'finish_notification_job', 'create_public_booking', 'create_verified_public_booking'
  )
order by p.proname, p.oid::regprocedure::text;

select 'authorization_triggers' as check_name,
       t.tgrelid::regclass as table_name,
       t.tgname,
       t.tgenabled,
       p.proname as function_name,
       owner_role.rolname as function_owner,
       p.prosecdef as security_definer,
       p.proconfig as function_settings,
       pg_get_triggerdef(t.oid) as trigger_definition,
       pg_get_functiondef(p.oid) as function_definition
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
join pg_proc p on p.oid = t.tgfoid
join pg_roles owner_role on owner_role.oid = p.proowner
where not t.tgisinternal
  and n.nspname = 'public'
  and (c.relname in ('appointments', 'clients') or p.proname = 'sync_appointment_notification_jobs')
order by c.relname, t.tgname;

select 'appointment_notification_tenant_mismatches' as check_name,
       count(*) as mismatch_count
from public.notification_jobs j
join public.appointments a on a.id = j.appointment_id
where j.org_id is distinct from a.org_id;

select 'appointment_overlap_constraint' as check_name,
       conname,
       convalidated,
       pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid = 'public.appointments'::regclass
  and conname = 'appointments_no_overlap_by_staff';

select 'privileged_rpc_execute' as check_name,
       p.oid::regprocedure as function_name,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'create_public_booking', 'create_verified_public_booking',
    'reserve_booking_email_challenge', 'check_public_booking_rate_limit',
    'claim_due_notification_jobs', 'finish_notification_job'
  )
order by p.proname, p.oid::regprocedure::text;

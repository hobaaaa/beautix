# Phase 1.6 Security Hardening Plan

## Prepared changes

1. Add `20261209_database_authorization_hardening.sql` after the existing `20261202_notification_reliability.sql` migration.
2. Keep legacy permissive policies intact and add restrictive RLS fences for appointments and clients. This avoids silently deleting policies whose full production definitions were not supplied.
3. Preserve the deployed `is_org_member(_org_id uuid)` named argument, qualify the `SECURITY DEFINER` membership lookup, remove `PUBLIC`/`anon` execute, and grant it only to authenticated and service roles.
4. Remove customer SELECT/UPDATE on base `clients`; RLS cannot mask internal columns. Preserve customer identity through `link_customer_clients()` and `link_customer_client(uuid)`, returning only approved fields. New links require the same non-empty email in `auth.users`, non-null `email_confirmed_at`, and JWT email; existing links remain readable through the narrow RPC. Customer direct updates are denied.
5. Add narrow SECURITY DEFINER ownership/booking predicates so customer appointment, service, staff, mapping and working-hours policies do not depend on customer-visible `clients` rows. Keep customer booking/cancellation paths functional without exposing internal client columns.
6. Add an appointment trigger that permits customer create only through the constrained confirmed-booking shape; permits customer update only for a future confirmed appointment changing to cancelled; prevents tenant reassignment; and validates same-organization client/service/staff relationships for member, service-role and database-operator writes alike.
7. Replace notification synchronization with the existing reliability/locking/reminder behavior plus explicit `org_id` scoping and mismatch rejection. Claim-token and retry semantics remain unchanged.
8. Add a synthetic two-organization PGlite regression script and a read-only catalog verification SQL script, including effective table/column privileges, function privileges/owners, policies, and trigger ownership.

## Policy/function disposition

- Keep the reported `appointments_customer_insert`, `appointments_customer_insert_own`, `appointments_customer_read`, `appointments_customer_select_own`, `appointments_customer_cancel`, and `appointments_member_all` policies. The more specific own-row policies remain useful, but every permissive legacy path is constrained by the new restrictive fences. No legacy policy is dropped because full production expressions were not supplied.
- Keep member/admin client policies. Drop `clients_customer_select_own` and the customer self-update path is fenced to members only; customer linking stays in SECURITY DEFINER RPCs. Existing email claim presence alone is not accepted as proof of ownership.
- Add the `appointments_authorization_*_fence` and `clients_authorization_*_fence` policies. The anonymous fences deny direct table access even if an unreported permissive anonymous policy exists.
- Replace the implementation of `public.is_org_member(_org_id uuid)` while preserving its argument name and membership semantics. Add narrow `is_customer_*` predicates, update the customer login/dashboard to use the safe RPC result, add `guard_client_authorization_fields()` and `guard_appointment_authorization_fields()` triggers, and replace `sync_appointment_notification_jobs()` with org-scoped equivalent behavior.
- Application changes are limited to removing direct customer reads of `clients`; customer login/dashboard continue using the existing account-linking RPC flow. Admin writes remain membership-authorized.

## Migration safety and prerequisites

- Additive migration only; no historical migration is edited.
- Apply only after the complete existing chain through `20261202_notification_reliability.sql` in a disposable staging project.
- The migration does not apply itself. Do not paste it into production before staging review, backup/restore rehearsal, and founder approval.
- It assumes the production-reported `org_members(org_id,user_id)`, `is_org_member(uuid)`, `notification_jobs_appointment_type_unique`, appointment/client columns, and trigger behavior exist. Validate these with `scripts/verify-authorization-hardening.sql` before staging.
- Preflight the count of notification jobs whose `org_id` differs from their appointment's `org_id`. Resolve any rows through an explicitly reviewed forward-fix; do not let the migration silently repair or delete data.
- Existing mismatches are deliberately rejected by notification sync on appointment change. Review the mismatch query before the migration.
- No production data mutation, production deployment, destructive operation, signup, onboarding, demo, or billing work is included.

## Deployment/rollback approach

1. Create an isolated disposable Supabase staging project from a verified schema-only baseline and synthetic fixtures.
2. Capture the full current production policy expressions, column grants, helper/function owner and grants, trigger definitions, constraints, and mismatch counts using read-only catalog queries.
3. Apply existing migrations in documented order to staging, then apply the new migration. Run the synthetic regression tests and controlled application flows.
4. Review all policy behavior and logs; verify customer booking/cancel, member lifecycle/client management, notification rescheduling, and overlap constraint.
5. Rehearse restoration to a separate project before any production approval.
6. If later approved, schedule a production window, pause notification Cron, wait for in-flight jobs, apply only the reviewed migration, deploy matching app code if required, verify read-only catalog state, then re-enable Cron.
7. Do not attempt rollback by removing restrictive policies or reopening privileges. Prefer a reviewed forward-fix or restore to a separate project.

## Unresolved evidence

- Full production expressions for the six appointment and seven client policies.
- `is_org_member` owner, exact function definition, ACL, and effective bypass-RLS behavior.
- Actual `appointments`/`clients` column grants and any unreported triggers or policies.
- Whether production contains appointment/notification tenant mismatches.
- Whether customer email-linking RPC ownership bypasses RLS as expected.
- Actual production effective table/column privileges and customer note exposure. Staging verification must confirm base client SELECT is denied to customers while organization members retain access.
- Exact production database login role used by SQL Editor maintenance (`session_user`) and the available operator roles; the prepared allowlist is `postgres` and `supabase_admin`, with relationship checks still mandatory.
- Disposable staging database availability and results of the regression script.

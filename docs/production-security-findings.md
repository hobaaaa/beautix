# Phase 1.6 Production Security Findings

## Scope and evidence

This review combines repository migration/application inspection with the production catalog findings supplied by the founder. Production SQL was not executed by this task, and the supplied catalog output did not include full policy expressions, function owners, function definitions, table grants by column, or trigger function source. Findings described as production-confirmed therefore rely on that supplied evidence and still require read-only staging/production verification.

No production data was read or changed, no migration was applied, and no deployment was performed.

## Confirmed production observations

- The six reported privileged RPCs exist and have no `EXECUTE` for `anon` or `authenticated`; `service_role` has `EXECUTE`.
- The 12 checked tables have RLS enabled.
- `appointments` has overlapping permissive customer policies alongside `appointments_member_all`. PostgreSQL permissive policies combine with OR, so the most restrictive policy does not narrow a legacy permissive policy.
- A reported legacy appointment read policy does not explicitly require `clients.org_id = appointments.org_id`.
- A reported customer appointment update policy accepts multiple statuses and authenticated has table-wide INSERT/UPDATE privileges. The policy alone does not confine a customer update to cancellation.
- `clients_self_update` authorizes rows by `user_id`, while authenticated can update every client column. That is not sufficient to protect tenant identity, account linkage, active state, or internal notes.
- Row-level customer SELECT policies do not mask columns. If customers have SELECT grants on the full `clients` row, a direct database API query may reveal their own internal `notes` or other fields even though the UI selects only a subset. Actual column SELECT grants were not provided and must be verified separately.
- Customer account linking in the repository checks the JWT email claim but does not check `auth.users.email_confirmed_at`; this is insufficient proof of email ownership for an unlinked record.
- An enabled `appointments_validate_booking` trigger validates confirmed booking validity but does not distinguish customer authorization from member operations.
- The notification synchronization trigger was reported to use appointment ID without explicit organization comparison in all early-return/rescheduling conditions.
- `is_org_member(uuid)` was reported as `STABLE SECURITY DEFINER`, `search_path=public`, with membership lookup against `org_members` and `auth.uid()`.
- `supabase_migrations.schema_migrations` is absent in production. This is not evidence that migrations were not applied.

## Repository evidence

- `supabase/migrations/20260713_customer_booking_availability.sql` defines a strict `appointments_customer_insert_own` policy, but does not define the reported legacy policies.
- `supabase/migrations/20260711_customer_auth_identity.sql` defines customer appointment/client read policies and customer linking RPCs; the candidate hardening migration replaces the linking functions with confirmed-email checks and removes direct customer base-table reads.
- `supabase/migrations/20260713_customer_cancel_appointment.sql` routes supported cancellation through `cancel_customer_appointment(uuid, uuid)`, which restricts it to a future confirmed appointment owned by the customer.
- `app/api/customer/appointments/route.ts` inserts a confirmed appointment with null notes and obtains client/org context server-side.
- `app/api/customer/appointments/[appointmentId]/cancel/route.ts` invokes the cancellation RPC.
- No customer profile-edit page or API route was found. Admin client APIs edit profile fields and active state.
- Admin appointment APIs update lifecycle, booking fields, and notes through the authenticated Supabase user client.
- `supabase/migrations/20261202_booking_security.sql` defines confirmed-booking validity checks; `20261202_notification_reliability.sql` defines notification synchronization and preserves claim/retry fields.

## Risk ranking

| Priority | Finding | Status |
| --- | --- | --- |
| P1 | Broad appointment permissive policies plus table-wide authenticated UPDATE can allow unauthorized field/status changes unless constrained at the database boundary. | Production catalog finding supplied; full expressions still need read-only capture. |
| P1 | Customer client UPDATE permission can expose protected identity, tenant, status, and internal-note fields. | Production catalog finding supplied; app has no customer profile editor. |
| P1 | Appointment validity trigger is not itself an authorization control and does not establish who may make a lifecycle transition. | Production trigger behavior supplied and source migration reviewed. |
| P1 | Appointment/notification tenant consistency should be explicit to avoid mismatched jobs being mutated by synchronization. | Production trigger behavior supplied; source migration reviewed. |
| P2 | Membership helper owner, effective grants, and safe behavior under RLS need catalog verification. | Definition summary supplied, owner/grants not supplied. |
| P2 | Production migration ledger relation is absent. | Confirmed by founder; migration application history must be reconstructed from schema state, not inferred. |
| P2 | Customer row-level SELECT may expose internal client fields such as `notes` if full-column SELECT is granted. | Production exposure is unverified because effective grants were not captured. The prepared candidate removes direct customer base-table reads and verification SQL now reports effective `clients.notes` SELECT. |

## Chosen security boundary

The prepared migration adds restrictive RLS fences rather than deleting named legacy permissive policies. It keeps organization-member operations on the existing `org_members` membership model. Database triggers distinguish an authenticated member from a customer, block customer appointment mutations except a future confirmed-to-cancelled transition, and limit customer client writes to email-matched account linking only. Trusted `service_role` operations remain server-side. The current cancellation RPC and appointment/notification lifecycle are retained.

This design is a candidate for disposable staging, not production approval. See [authorization matrix](./authorization-matrix.md), [hardening plan](./security-hardening-plan.md), and [test report](./security-hardening-test-report.md).

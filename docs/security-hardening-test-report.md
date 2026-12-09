# Phase 1.6 Security Hardening Test Report

**Status: BLOCKED for execution/readiness.** A disposable staging Supabase project was not available or verified in this task. No write test was pointed at production.

## Prepared tests

- `scripts/test-authorization-hardening.mjs`: synthetic organization A/B fixture, pre-existing `is_org_member(_org_id uuid)` signature, fake local Auth users/claims, hidden related-table RLS, cancellation RPC, and the prepared migration in an explicitly supplied temporary PGlite installation.
- Coverage includes verified, unverified and empty-email linking; denied direct customer client reads/updates (including notes); customer booking/cancellation; unauthorized transitions; cross-tenant relationship mutations; member operations; service-role booking; SQL-operator relationship integrity; notification synchronization and mismatch rejection.
- `scripts/verify-authorization-hardening.sql`: read-only checks for RLS/policies, effective table and column privileges (including customer access to `clients.notes`), table/function owners, function execution privileges, triggers, tenant mismatch rows, and overlap constraint.
- Existing `scripts/test-security-migrations.mjs` already exercises booking validation, overlap constraint, notification retry/recovery, and selected service-only grants; it is a separate synthetic harness and does not exercise all legacy authorization policies.
- Existing `npm.cmd run test:booking` covers application-level booking/slot validation, not database RLS.

When package registry access is available, run it without adding PGlite to the project dependencies:

```powershell
npm.cmd install --prefix "$env:TEMP/artexo-auth-pg" --no-save --no-audit --no-fund @electric-sql/pglite
npm.cmd run test:authorization -- "$env:TEMP/artexo-auth-pg/node_modules/@electric-sql/pglite/dist/index.js"
```

## Execution record

| Test | Result | Evidence/limitation |
| --- | --- | --- |
| JavaScript syntax check for new synthetic harness | Passed | `node --check scripts/test-authorization-hardening.mjs`; this does not execute SQL. |
| New PGlite authorization migration test | Not run | `@electric-sql/pglite` is not a project dependency; no package was added. Temporary module path was checked and is absent. |
| Staging RLS/direct database API tests | Blocked | No disposable staging project was configured/verified. |
| Production mutation tests | Intentionally not run | Prohibited by the task. |
| Existing booking unit tests | Passed: 17/17 | `npm.cmd run test:booking`, executed during this correction pass. |
| ESLint | Passed | `npm.cmd run lint`, executed during this correction pass. |
| Next.js production build | Blocked | `npm.cmd run build` could not acquire `.next/lock` and got `EPERM` opening `.next/trace` and `.next/trace-build`; no files were deleted and no process was stopped. Retry when no other Next process holds `.next`. |
| Existing migration PGlite suite | Not run in this task | Requires temporary PGlite module and does not model the reported production legacy policies. |

## Expected regression coverage

The prepared test script covers the final cases listed above but has not been executed. It does not replace staging verification of Supabase role claims, actual grants/policies, function ownership, SQL Editor `session_user`, migration-chain compatibility, or real concurrent database sessions. No test result is claimed as passed.

## Founder actions before readiness

1. In Supabase Dashboard, create a separate disposable project (not a clone); select the same region if practical, use a new staging project name and unique DB password, and do not import any production rows.
2. The repository lacks a core bootstrap migration. Follow [the schema-only baseline procedure](./migration-chain-audit.md#safe-schema-only-baseline-capture) to capture/review public DDL only; do not export credentials or table data. Keep any raw dump private and do not commit it.
3. Reconcile that baseline against the complete migration order in `docs/PRODUCTION_DEPLOY_CHECKLIST.md`. Apply the historical migrations in order to staging only, then run `scripts/verify-authorization-hardening.sql` before the candidate migration.
4. Set staging-only Auth redirect URLs and isolated env values. Disable Cron, use only test recipients, and do not configure production Resend/Turnstile secrets. Create synthetic Org A/B, admin/customer Auth users, and client/service/staff records.
5. Run `scripts/verify-authorization-hardening.sql` read-only against staging and save sanitized catalog results. Apply `20261209_database_authorization_hardening.sql` only after confirming preflight assumptions and zero/reviewed notification tenant mismatches.
6. Install PGlite only under a temporary directory and run the synthetic test command above. Then execute `npm.cmd run test:booking` and manually verify customer login, booking, cancellation, admin lifecycle/client edits, and notification consistency against staging data.
7. Re-run the read-only verification SQL, rehearse restore to another disposable project, and record exact results. Production remains prohibited until separate explicit approval.

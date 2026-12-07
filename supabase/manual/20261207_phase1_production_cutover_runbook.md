# PHASE1 production cutover and forward recovery

This runbook prepares the two PHASE1 migrations for a reviewed production window. Nothing in it was executed against production.

## Files and order

1. `20261207_phase1_business_acl_precheck.sql` — capture owners, RLS, effective and explicit table/column grants, policies, triggers, and RPC grants.
2. `20261207_phase1_answers2_counts_readonly.sql` — collect aggregate counts only. It returns no company identifiers or answer bodies.
3. Confirm the existing `trg_strategy_data_bump_revision` and finance guard with the trigger inventory and the existing `20261206_stage5_finance_guard_precheck.sql` / postcheck.
4. Apply `supabase/migrations/20261207000000_story_answers2_legacy_read_only.sql`.
5. Run `20261207_story_answers2_acl_postcheck.sql`; rerun the aggregate count query. Do not proceed if the postcheck has unexpected ACL changes or any main/legacy mismatch. Treat `ambiguous_empty_main_company_count` as a manual migration queue. The migration does not infer deletion from an empty array and does not copy, delete, or print answers.
6. Apply `supabase/migrations/20261207000100_business_acl_snapshot_rpc.sql`.
7. Run `20261207_phase1_business_acl_postcheck.sql`, the answers2 postcheck, and the existing PT409/revision/finance-guard postchecks. Compare service_role table and column rights, trigger definitions, and revision behavior to the saved precheck.
8. Deploy the matching application build from the reviewed branch. Keep writes gated until the smoke checks below pass.
9. Remove the maintenance gate. Apply the independent `20261207_okrs_acl_emergency_*` runbook only as a separate change window, with its own precheck, approval, apply, and postcheck.

The answers2 migration precedes the business ACL migration because the latter assumes the legacy-read ACL contract. Both migrations are transactional; the second migration also protects story_answers2 if the first was omitted, but the prescribed order makes each intermediate state reviewable.

## Maintenance window

Before migration, drain active saves and enable a maintenance response at the application/API edge. The gate must return an explicit retryable error for every mutating route and for mutating methods at the Supabase REST endpoint; keep reads available where possible. Confirm the gate from an external client before running either migration. During each migration, PostgreSQL's DDL locks serialize conflicting transactions; requests waiting on the lock must be rechecked after commit.

Do not use `ALTER ROLE authenticator SET default_transaction_read_only=on` as the write gate. In the isolated PostgREST v12.2.12 test it did not stop writes because PostgREST opens write transactions explicitly. Do not temporarily restore direct `strategy_data` UPDATE grants. If the deployed Supabase gateway cannot block direct REST mutations for the window, schedule the change only after arranging a tested gateway-level write gate; app-host maintenance alone cannot block clients calling the Supabase URL directly.

For already-open tabs, show the maintenance message and require reload after deployment. The new database ACL rejects the old direct `strategy_data` update path; it does not rely on a UI version string. Explain that stale unsaved edits must be copied/exported before reload where possible. After reload, the matching app re-reads the committed snapshot and revision before allowing a save.

## Post-deploy smoke checks

With synthetic test accounts in the isolated environment first, then approved production accounts during the window:

- Admin/manager: load and save a full strategy snapshot through the revisioned RPC; reload and confirm the same revision/data.
- Member: save an assigned, started KPI/KR actual and progress update; confirm revision advances once and the row is visible after reload.
- Member: attempt an unassigned project, target/owner/status change, full strategy save, direct strategy REST update, direct answers2 write, and unauthorized plan/OKR write; each must be rejected without changing stored rows.
- Stage5 finance API: confirm manager authorization, company membership, expected revision, and a valid finance actual update; confirm direct snapshot-RPC finance actual edits remain blocked by the finance guard.
- Test stale revision and an old-tab direct write; expect PT409 for the stale RPC and permission denial for the direct write. Confirm unsaved client state remains available for recovery before reloading.
- Read answers2 aggregates again. Do not declare answer migration complete while ambiguous or mismatch counts remain.

Record HTTP status, PT409 code, revision before/after, role/company test identifiers in the internal change record only. Do not paste answer bodies or customer JSON into SQL Editor output or the audit report.

## Stop and recover

If either postcheck or smoke check fails, leave the maintenance gate enabled. Do not deploy old frontend bundles as a compatibility fix and do not re-grant direct table writes. Keep the database migrations in place and restore service by forward-fixing the application/RPC contract, then deploy the matching build and repeat postchecks.

If the only failure is a missing EXECUTE grant for one of the revisioned save RPCs, review the function owner, SECURITY DEFINER flag, fixed search_path, direct-table ACLs, and matching deployed app first. Then run `20261207_phase1_forward_recovery.sql` as postgres, followed by the business ACL postcheck and smoke tests. It grants EXECUTE only to authenticated and explicitly aborts if direct strategy_data UPDATE or story_answers2 writes are effective. This recovery script was tested in isolated PostgreSQL/PostgREST by revoking the partial RPC grant (request rejected) and restoring it (RPC reached PT409 on an intentionally stale revision); the old direct PATCH stayed denied.

If the app deployment fails after DB migrations, keep writes disabled and deploy/fix forward. The pre-migration app is not a supported rollback target because it may use the now-denied direct write path. There is no tested safe down-migration for these ACL/RPC changes. Preserve the migration state and data; use a reviewed forward migration or deploy the matching application revision. Only resume writes after the postchecks and smoke checks pass.

## Verification limits

The runbook SQL and recovery path were executed only against disposable PostgreSQL 15 and an internal PostgREST 12.2.12 service with synthetic rows and fake JWTs. The gateway maintenance configuration, full Supabase Auth, production ACLs/data, real browser sessions, and the production deploy/restore path still require an isolated Supabase environment and an approved operational window. No production endpoint or environment variable was used.

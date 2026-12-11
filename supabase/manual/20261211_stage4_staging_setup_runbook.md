# GROWTH SHIFT STAGE4 staging setup and dynamic test runbook

Status: preparation only. No production or staging database was changed by this work.

## Scope and evidence

The measured staging facts are that the five public tables are `audit_logs`, `companies`, `company_invites`, `company_members`, and `strategy_data`; the two Stage 4 tables and the migration ledger are absent. Function inventory and exact live column/constraint definitions still require the read-only precheck. The production Stage 4 tables are owned by `postgres`, RLS is enabled, and the three document triggers are enabled. Run [`20261211_stage4_staging_inventory.sql`](20261211_stage4_staging_inventory.sql) and [`20261211_stage4_staging_apply_precheck.sql`](20261211_stage4_staging_apply_precheck.sql) on growth-staging before applying anything; these scripts read catalog metadata only.

Canonical SQL already in the repository:

1. `supabase/pending/20261110_stage4_plan_documents.sql` — Stage 4 document and event tables, constraints, indexes, policies, guard/audit functions and triggers, project identity RPC, legacy `stage4_use_draft`.
2. `supabase/pending/20261110_stage4_plan_documents_grants.sql` — least-privilege table grants and anon revoke for the project identity RPC.
3. `supabase/pending/20261113_stage4_use_draft_migration.sql` — transition for an earlier Stage 4 schema. It is not needed for the measured staging state because both Stage 4 tables are absent and the canonical base file already contains the current DRAFT replacement/audit definitions.
4. `supabase/migrations/20261211000100_stage4_use_draft_service_rpc.sql` — service_role-only verified-draft RPC and revocation of all API-role EXECUTE privileges on the old RPC.

The staging-specific, guarded, single-transaction SQL is [`20261211_stage4_staging_apply.sql`](20261211_stage4_staging_apply.sql). It contains only the Stage 4 document/event schema and required grant/RPC definitions. It intentionally leaves out `stage4_assign_project_identity`; the fictional test strategy must be seeded with stable project IDs. The script does not alter the five pre-existing tables or their rows.

Do not apply `supabase/pending/20261118_stage4_lifecycle_adoption_lock.sql`: repository notes explicitly mark it unapplied and not for production; it is not needed for the requested hardening tests.

## Exact staging object inventory needed

Compare the inventory output with the canonical files above and with the production read-only precheck output. At minimum the Stage 4 test path depends on:

- `public.companies(id)`;
- `public.company_members(company_id, user_id, role)`;
- `public.strategy_data(id, company_id, departments, revision)` and its normal RLS/write path;
- `public.stage4_plan_documents` and `public.stage4_plan_document_events` with their canonical columns, constraints, indexes and RLS policies;
- the production RESTRICTIVE `phase1_plan_insert_guard`, `phase1_plan_update_guard`, and `phase1_plan_delete_guard`, limiting authenticated writes to same-company admin/manager;
- `stage4_plan_documents_guard_trg`, `stage4_plan_documents_draft_guard_trg`, `stage4_plan_documents_audit_trg` and their exact function bodies;
- the legacy `stage4_use_draft`, and the new `stage4_use_draft_verified` after hardening;
- `auth.uid()`, `gen_random_uuid()`, Supabase API roles, and required grants.

The `stage4_guard_project_lifecycle` and `stage4_guard_plan_adoption_lifecycle` trigger functions are optional objects from the explicitly unapplied lifecycle-lock SQL, not prerequisites for this test. Their absence is not a gap to repair for this request.

## Production and staging authorization comparison

| Object / operation | Production fact supplied for this review | Staging before setup | Staging SQL after setup |
|---|---|---|---|
| plan/event tables | Owner `postgres`; RLS enabled | Both absent | Created by `postgres`; RLS enabled |
| authenticated plan INSERT/UPDATE/DELETE | Three RESTRICTIVE `phase1_plan_*_guard` policies limit writes to same-company admin/manager | No Stage 4 policies | Same three RESTRICTIVE policies plus the base PERMISSIVE collaboration policies |
| member plan read | Not blocked by the reported write guards | No Stage 4 policies | Same-company member SELECT preserved |
| event history | Trigger-based audit; same-company access | Table absent | Same-company SELECT, no authenticated write grant/policy; trigger writes retained |
| old draft RPC | Previously reported authenticated EXECUTE; current ACL should be confirmed if production may have changed since capture | Absent | Exists but EXECUTE revoked from PUBLIC, anon, authenticated, and service_role |
| verified draft RPC | Not in supplied production snapshot unless separately applied | Absent | EXECUTE only for `service_role` |
| actuals and other employee write paths | Separate policies | Existing tables retained | Untouched; SQL changes policies only on the new Stage 4 documents table |

The three production policy definitions are in `supabase/migrations/20261207000100_business_acl_snapshot_rpc.sql` and corresponding apply SQL. The staging script copies those predicates; it does not replay the broader Phase 1 migration.

## Non-destructive SQL application order

Do not run a full setup file blindly against a partly populated database. The base schema uses `CREATE TABLE IF NOT EXISTS` but creates policies without `IF NOT EXISTS`, and drops/recreates named triggers. That is safe for an empty Stage 4 namespace, but not a reliable schema reconciler and could replace existing trigger definitions.

1. Run both read-only prechecks. Proceed only if every row in `20261211_stage4_staging_apply_precheck.sql` reports `PASS`, the five known tables still match, and no unexpected Stage 4 function or object appears in the inventory.
2. Apply the single [`20261211_stage4_staging_apply.sql`](20261211_stage4_staging_apply.sql) script on growth-staging. It rechecks the critical preconditions inside its transaction, aborts if Stage 4 tables/functions already exist or prerequisite column types differ, runs the canonical definitions, checks owners/RLS/triggers/RPC ACLs, and commits only if postconditions pass.
3. If precheck or the guarded script stops, do not proceed with a partial hand-built replay. Compare the live definitions and prepare a separate reviewed delta. No table drop or data rewrite is needed for the clean measured state.
4. Immediately rerun the inventory and `20261211_stage4_rpc_release_precheck.sql`. Verify the two Stage 4 tables are postgres-owned with RLS enabled; all three document triggers are enabled; the new RPC is executable by `service_role` only; the old RPC is not executable by `PUBLIC`, `anon`, `authenticated`, or `service_role`; expected policies and constraints match source.

The initial schema file and the later migrations are not one atomic transaction when pasted as separate SQL Editor submissions. Keep the staging Stage 4 routes disabled until the postcheck passes. If any step errors, stop before the next file; do not retry the full base schema on a partial install.

## Dependency order

`companies` and `strategy_data` + `company_members` + Supabase roles/functions → Stage 4 document/event tables → guard/audit functions and triggers → RLS policies → table grants → verified service RPC + legacy RPC revoke → test-only fixtures and Auth users. A prior-schema transition migration is not required for the measured clean-table state. Stable project IDs avoid the optional identity-assignment RPC.

The new RPC relies on `company_members`, `strategy_data`, and the document row. Its `SECURITY DEFINER` owner is set to `postgres`, and the migration deliberately fails unless `stage4_plan_documents` is also owned by `postgres`; the draft-immutability trigger compares `current_user` with that table owner.

## Real JWT and Data API test plan

Run only after staging setup and postcheck. Use separate staging Auth users for fictional Company A and B: A admin, A manager, A member, B admin, plus an authenticated user with no company membership. Use the staging project's public/anon key and each user's real access token. Never use a production URL, key, user, or customer row. Keep the service-role key only in the Stage 4 server environment; do not put it in a browser, test output, or request from the tester's workstation.

Create Company A/B, memberships, and a minimal fictional `strategy_data` project through the reviewed staging fixture setup. No existing staging rows should be edited or deleted. Record the fixture UUIDs so the final integrity check can compare exactly those test objects.

For direct Data API calls, use `Authorization: Bearer <staging-user-access-token>` and `apikey: <staging-public-key>`:

| Test | Operation | Expected result |
|---|---|---|
| normal read | `GET /rest/v1/stage4_plan_documents?company_id=eq.<A>&select=id,company_id,strategy_id,project_id,status,version` | A's fixture visible to A roles; no B fixture visible. |
| cross-company read | same GET filtered to B with A admin/manager/member JWT | Empty result; no B data returned. |
| normal edit | `PUT /api/stage4/plan-documents` with A manager/admin JWT, expected version, allowed `userEdits` | Success and version advances once. The same write with A member JWT is denied by the API. |
| direct member DML | With A member JWT, try Data API `POST`, `PATCH` (including `adopted`/`started` fields with next version), and `DELETE` on A's plan | All three must be denied by the RESTRICTIVE admin/manager policies even though base PERMISSIVE collaboration policies include `member`. No row or audit event changes. |
| signed replacement | Obtain a preview from `POST /api/stage4/plan-documents/preview`, then submit the returned draft/token to `POST /api/stage4/plan-documents/use-draft` using A admin or manager JWT | Success, version advances, `updated_by` is that JWT user, and a `DRAFT_REPLACED` audit event is present. |
| invalid replacement | Repeat with missing, modified, or expired preview token/draft | Rejected; document version and event count do not change. |
| member replacement | Call the use-draft API with A member JWT and an otherwise valid preview | Rejected; no document or event change. |
| foreign-company API | Call the API with A JWT but B company/strategy/project IDs | Rejected/not found; B data and event history unchanged. |
| legacy direct RPC | `POST /rest/v1/rpc/stage4_use_draft` as authenticated A admin/manager | Permission denied (normally HTTP 401/403); no mutation. |
| new direct RPC | `POST /rest/v1/rpc/stage4_use_draft_verified` as authenticated A admin/manager, including a real A user UUID as `p_actor_user_id` | Permission denied; no mutation. |
| no-membership | Read, edit, both direct RPCs, and Stage 4 API using authenticated unassigned user JWT | No data returned and every write/RPC denied. |
| adopt/start | Use normal Stage 4 transition API as authorized A admin/manager, then verify current status and audit events | Normal transition succeeds and `ADOPTED`/`STARTED` audit event is recorded. Use a separate fixture for start because started plans cannot be replaced. |
| audit append-only | Try direct authenticated `POST/PATCH/DELETE` on `stage4_plan_document_events` | Denied; trigger-generated records remain readable to same-company members only. |

Use the installed PostgREST/OpenAPI argument names for the direct RPC requests. For the legacy/new RPC denial tests, any payload is sufficient to confirm the ACL rejection; do not try a valid signed payload through Data API because these RPCs are intentionally inaccessible to authenticated clients. Capture HTTP status and a redacted response body only.

The direct API path for successful signed replacement is the application's `/api/stage4/plan-documents/use-draft` route. The new RPC is called only by the server-side gateway. AI preview may invoke the configured model provider; use an approved staging test provider/budget and one request per test, or stop before the AI-dependent cases. Do not run load tests.

## Integrity checks and pass criteria

Before and after each group, read only the known fixture IDs with a staging admin/owner SQL session and record row version/status/updated_by plus event counts. Passing requires:

- authorized admin/manager signed replacement and ordinary edit/adopt/start flows succeed;
- unsigned/tampered/expired preview, member, foreign-company, and unassigned access fail;
- both legacy and new direct RPC calls are denied to authenticated JWTs;
- all three `phase1_plan_*_guard` policies are `RESTRICTIVE`, target `authenticated`, and require same-company admin/manager membership;
- audit actor matches the signed-in API user and `DRAFT_REPLACED`, `ADOPTED`, and `STARTED` events are present where expected;
- every rejected operation leaves the fixture document and its event count unchanged;
- no pre-existing staging fixture row changed. Do not inspect unrelated rows or export them.

## Risks and rollback

- Applying the base file to a partially initialized staging database can collide with existing policy names or recreate triggers. The read-only inventory gate and case selection above are mandatory.
- The base `stage4_plan_documents_*` policies are PERMISSIVE and include members for collaboration. Production also has three RESTRICTIVE `phase1_plan_*_guard` policies. Staging now receives those same restrictions, which narrow authenticated document INSERT/UPDATE/DELETE to same-company admin/manager. The added policies apply only to `stage4_plan_documents`; they do not change `strategy_data`, OKR, actuals, or other employee data-entry paths.
- The legacy RPC is intentionally revoked by the last migration. Deploying application code before the DB migration can fail closed on signed replacement because the new RPC does not exist yet. Applying the DB migration before the application is ready also removes the old direct path; keep the Stage 4 route disabled until the new server code is live and smoke-tested.
- `service_role` remains a trusted backend capability. The database checks actor membership and company/strategy/project consistency, but the database function does not independently verify the preview HMAC. Keep the key exclusively in the dedicated server gateway and restrict its use to that call path.
- The lifecycle/adoption lock SQL is out of scope. Do not represent its absence as a failure of this security test, but record the separate lifecycle race limitation if relevant.

For a failed staging attempt, stop Stage 4 test traffic and preserve all rows. Prefer a forward corrective migration. Do not drop tables or restore the old authenticated grant. Any test fixture cleanup must be explicitly approved, scoped to recorded fictional fixture IDs, and performed only after evidence capture.

The apply SQL passed in-memory PGlite verification using a synthetic schema fixture: admin/manager inserts, updates, adoption/start, and manager delete succeeded; member direct INSERT was rejected and member UPDATE/DELETE returned zero rows; verified service-role replacement succeeded and audit events recorded the expected actors. The old RPC was denied to authenticated and the new RPC was executable only by `service_role`. Existing fixture rows in the three prerequisite tables remained unchanged; a second apply stopped at the guard. This does not replace live staging prechecks or real JWT/Data API tests; neither was executed here.

# Company knowledge migration recovery plan

This plan is for a future controlled application of `20261221000100_company_knowledge_one_step_approval.sql`. Nothing in this plan has been applied to production.

1. Take and verify a restorable database backup. Run `20261221_company_knowledge_precheck.sql` and retain only its count output with the change record. Stop if any of `survey_metrics_null_and_legacy_aggregate_incomplete`, `survey_metrics_present_but_no_aggregate_questions`, `evaluation_missing_target_or_scope_expansion`, `survey_count_negative_or_response_exceeds_population`, or `approved_version_period_overlap_pairs` is nonzero. Investigate with authorized administrators; do not dump or copy document text.
2. Apply the migration in a transaction and run `20261221_company_knowledge_postcheck.sql`. Confirm zero survey/evaluation/count/overlap violations, required validated constraints count is 3, `search_function_rejects_held` is 1, and `search_function_safe_or_reviewed_rule` is 1.
3. If application fails before commit, allow PostgreSQL to roll back the transaction and leave all rows untouched. Do not retry until the failing catalog/data condition is understood.
4. If postcheck fails after commit, pause further company-knowledge writes and use a reviewed forward-fix migration. Preserve existing approved records and drafts. Do not delete rows or bulk-mark chunks safe/reviewed. Correct only with an administrator-reviewed, individually audited rescreening path.
5. If a function defect prevents safe search, immediately replace the function with a restrictive version that excludes `auto_safety_status='held'`; keep existing RLS and grants. Do not restore a version that allows held rows through `reviewed=true`.
6. A full rollback is not an automatic action: it can restore stricter required metadata and make newly allowed drafts invalid. Only after a fresh count-only compatibility check shows no incompatible rows may a separately reviewed rollback restore the previous constraints. Restore from backup only if a forward fix cannot safely recover and after explicit data-owner approval.

The precheck and postcheck SQL select counts and catalog status only. They do not return titles, summaries, chunk contents, survey answers, or personal data.

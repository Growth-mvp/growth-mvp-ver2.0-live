-- PHASE1 final deployment: aggregate answers2 compatibility counts only.
-- No company identifiers, answer text, or business JSON are returned.
-- Run the single block in Supabase SQL Editor; it cannot write data.
BEGIN TRANSACTION READ ONLY;
WITH main_by_company AS (
  SELECT company_id,
         count(*) AS strategy_rows,
         count(*) FILTER (WHERE answers2 IS NULL) AS main_null_rows,
         count(*) FILTER (WHERE jsonb_typeof(answers2) = 'array' AND jsonb_array_length(answers2) = 0) AS main_empty_array_rows,
         count(*) FILTER (WHERE jsonb_typeof(answers2) = 'array' AND jsonb_array_length(answers2) > 0) AS main_nonempty_array_rows
  FROM public.strategy_data
  GROUP BY company_id
), legacy_by_company AS (
  SELECT company_id,
         count(*) AS legacy_rows,
         count(*) FILTER (WHERE jsonb_typeof(answers2) = 'array' AND jsonb_array_length(answers2) > 0) AS legacy_nonempty_rows,
         coalesce(sum(CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) ELSE 0 END), 0) AS legacy_answer_item_count
  FROM public.story_answers2
  GROUP BY company_id
), pairs AS (
  SELECT coalesce(m.company_id,l.company_id) AS company_id,
         coalesce(m.strategy_rows,0) AS strategy_rows,
         coalesce(m.main_null_rows,0) AS main_null_rows,
         coalesce(m.main_empty_array_rows,0) AS main_empty_array_rows,
         coalesce(m.main_nonempty_array_rows,0) AS main_nonempty_array_rows,
         coalesce(l.legacy_rows,0) AS legacy_rows,
         coalesce(l.legacy_nonempty_rows,0) AS legacy_nonempty_rows,
         coalesce(l.legacy_answer_item_count,0) AS legacy_answer_item_count,
         l.company_id IS NOT NULL AS has_legacy_row
  FROM main_by_company m FULL JOIN legacy_by_company l USING (company_id)
), comparisons AS (
  SELECT p.*,
         EXISTS (
           SELECT 1 FROM public.story_answers2 sa
           JOIN public.strategy_data sd ON sd.company_id = sa.company_id
           WHERE sa.company_id = p.company_id
             AND jsonb_typeof(sa.answers2) = 'array' AND jsonb_array_length(sa.answers2) > 0
             AND jsonb_typeof(sd.answers2) = 'array' AND jsonb_array_length(sd.answers2) > 0
             AND sa.answers2 IS DISTINCT FROM sd.answers2
         ) AS has_mismatch,
         EXISTS (
           SELECT 1 FROM public.story_answers2 sa
           JOIN public.strategy_data sd ON sd.company_id = sa.company_id
           WHERE sa.company_id = p.company_id
             AND jsonb_typeof(sa.answers2) = 'array' AND jsonb_array_length(sa.answers2) > 0
             AND sa.answers2 = sd.answers2
         ) AS has_match
  FROM pairs p
)
SELECT coalesce(sum(strategy_rows), 0) AS strategy_row_count,
       coalesce(sum(main_null_rows), 0) AS main_null_count,
       coalesce(sum(main_empty_array_rows), 0) AS main_empty_array_count,
       coalesce(sum(main_nonempty_array_rows), 0) AS main_nonempty_array_count,
       coalesce(sum(legacy_rows), 0) AS legacy_row_count,
       coalesce(sum(legacy_nonempty_rows), 0) AS legacy_nonempty_row_count,
       coalesce(sum(legacy_answer_item_count), 0) AS legacy_answer_item_count,
       count(*) FILTER (WHERE main_empty_array_rows > 0 AND coalesce(legacy_nonempty_rows, 0) > 0) AS ambiguous_empty_main_company_count,
       count(*) FILTER (WHERE main_null_rows > 0 AND coalesce(legacy_nonempty_rows, 0) > 0) AS null_main_legacy_company_count,
       count(*) FILTER (WHERE main_nonempty_array_rows > 0 AND coalesce(legacy_nonempty_rows, 0) > 0) AS both_nonempty_company_count,
       count(*) FILTER (WHERE has_mismatch) AS mismatch_company_count,
       count(*) FILTER (WHERE has_match) AS match_company_count
FROM comparisons;
ROLLBACK;

-- Interpretation:
-- * ambiguous_empty_main_company_count > 0: queue for explicit review; do not treat [] as deletion.
-- * null_main_legacy_company_count > 0: legacy fallback population; preserve until reviewed.
-- * mismatch_company_count > 0: stop migration rollout and resolve in a separately approved migration.
-- * answers12 is not read or changed by this query or the answers2 migrations.

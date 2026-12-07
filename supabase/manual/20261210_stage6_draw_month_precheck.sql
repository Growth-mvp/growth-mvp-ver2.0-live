-- READ ONLY. Run before applying 20261210000000_stage6_draw_month_guard.sql.
-- Reports existing invalid stored drawMonth values; it never changes data.
BEGIN TRANSACTION READ ONLY;

SELECT current_database() AS database_name,
       current_user AS executed_as,
       to_regclass('public.strategy_data') AS strategy_data_table,
       (SELECT data_type FROM information_schema.columns
        WHERE table_schema='public' AND table_name='strategy_data'
          AND column_name='csv_finance_data') AS csv_finance_data_type;

WITH RECURSIVE unwrapped AS (
  SELECT s.id, s.company_id, s.revision, s.csv_finance_data AS payload, 0 AS depth
  FROM public.strategy_data s
  UNION ALL
  SELECT u.id, u.company_id, u.revision,
         CASE
           WHEN jsonb_typeof(u.payload) = 'array' THEN u.payload -> 0
           ELSE u.payload -> k.key
         END,
         u.depth + 1
  FROM unwrapped u
  LEFT JOIN LATERAL (
    SELECT key FROM jsonb_object_keys(
      CASE WHEN jsonb_typeof(u.payload) = 'object' THEN u.payload ELSE '{}'::jsonb END
    ) AS keys(key)
    LIMIT 1
  ) k ON true
  WHERE u.depth < 100
    AND ((jsonb_typeof(u.payload) = 'array' AND jsonb_array_length(u.payload) = 1)
      OR (jsonb_typeof(u.payload) = 'object'
        AND (SELECT count(*) = 1 FROM jsonb_object_keys(u.payload))
        AND k.key ~ '^[0-9]+$'))
), normalized AS (
  SELECT DISTINCT ON (id) id, company_id, revision, payload
  FROM unwrapped
  ORDER BY id, depth DESC
), loan_values AS (
  SELECT n.id AS strategy_id, n.company_id, n.revision,
         loan.ordinality AS loan_index,
         loan.value -> 'drawMonth' AS draw_month
  FROM normalized n
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE
      WHEN jsonb_typeof(n.payload -> 'financePlanAssumptions' -> 'newLoans') = 'array'
        THEN n.payload -> 'financePlanAssumptions' -> 'newLoans'
      ELSE '[]'::jsonb
    END
  ) WITH ORDINALITY AS loan(value, ordinality)
  WHERE jsonb_typeof(loan.value) = 'object'
    AND loan.value ? 'drawMonth'
)
SELECT strategy_id, company_id, revision, loan_index,
       jsonb_typeof(draw_month) AS stored_type,
       draw_month AS stored_value,
       CASE
         WHEN jsonb_typeof(draw_month) NOT IN ('number', 'null') THEN 'not a number or null'
         WHEN jsonb_typeof(draw_month) = 'number'
           AND ((draw_month #>> '{}')::numeric < 1 OR (draw_month #>> '{}')::numeric > 12)
           THEN 'outside 1..12'
         WHEN jsonb_typeof(draw_month) = 'number'
           AND (draw_month #>> '{}')::numeric <> trunc((draw_month #>> '{}')::numeric)
           THEN 'not an integer'
       END AS issue
FROM loan_values
WHERE jsonb_typeof(draw_month) NOT IN ('number', 'null')
   OR (jsonb_typeof(draw_month) = 'number'
       AND ((draw_month #>> '{}')::numeric < 1
         OR (draw_month #>> '{}')::numeric > 12
         OR (draw_month #>> '{}')::numeric <> trunc((draw_month #>> '{}')::numeric)))
ORDER BY company_id, strategy_id, loan_index;

ROLLBACK;

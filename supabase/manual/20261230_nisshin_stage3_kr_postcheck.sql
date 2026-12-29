-- READ ONLY postcheck; run in the same session as the restore to include source counts.
WITH targets(candidate_id, project_id) AS (
  VALUES ('np-5d6aa831', 'p-np-5d6aa831'), ('np-e4103049', 'p-np-e4103049')
)
SELECT s.revision, t.candidate_id, t.project_id,
       jsonb_array_length(coalesce(p->'okrsV2','[]'::jsonb)) AS restored_kr_count,
       p->'okrsV2' AS restored_structured_krs,
       p #> '{okrs,0,keyResults}' AS compatible_legacy_labels,
       (SELECT count(*) FROM jsonb_array_elements(coalesce(p->'okrsV2','[]'::jsonb)) k
        WHERE nullif(k->>'id','') IS NULL) AS missing_ids,
       (SELECT count(*) FROM jsonb_array_elements(coalesce(p->'okrsV2','[]'::jsonb)) k
        WHERE k ? 'actual' OR k ? 'actualHistory') AS unexpected_actual_payloads
FROM public.strategy_data s CROSS JOIN targets t
CROSS JOIN LATERAL jsonb_array_elements(s.departments) d
CROSS JOIN LATERAL jsonb_array_elements(d->'projects') p
WHERE s.id='a829c46e-b8b0-4c8e-bdad-a590a6bbe8e3'::uuid
  AND s.company_id='13ebfcc1-a6dc-4cda-98a9-8a218b136059'::uuid
  AND p->>'id'=t.project_id
ORDER BY t.project_id;
-- Expected: exactly two rows, three IDs per project, labels match source KR labels;
-- target/current/due remain null or absent, and financial fields were not modified.

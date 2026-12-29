-- READ ONLY. Run before the targeted repair. The repair is expected to stop if any row differs.
WITH scope AS (
  SELECT '13ebfcc1-a6dc-4cda-98a9-8a218b136059'::uuid AS company_id,
         'a829c46e-b8b0-4c8e-bdad-a590a6bbe8e3'::uuid AS strategy_id
), targets(candidate_id, project_id) AS (
  VALUES ('np-5d6aa831', 'p-np-5d6aa831'), ('np-e4103049', 'p-np-e4103049')
), source AS (
  SELECT t.candidate_id, t.project_id, c->'project' AS project,
         jsonb_array_length(coalesce(c->'project' #> '{okrs,0,keyResults}', '[]'::jsonb)) AS source_kr_count
  FROM scope s
  JOIN public.stage3_strategy_books b ON b.company_id=s.company_id AND b.strategy_id=s.strategy_id
  CROSS JOIN targets t
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(b.state->'drafts','[]'::jsonb)) d
  CROSS JOIN LATERAL jsonb_array_elements(coalesce(d->'newProjects','[]'::jsonb)) c
  WHERE d->>'draftId'='draft-de96e627-674b-4093-89e0-92d1ea3cec44'
    AND c->>'candidateId'=t.candidate_id
)
SELECT s.id AS strategy_id, s.company_id, s.revision, b.version AS book_version,
       x.candidate_id, x.project_id, x.source_kr_count,
       p->'okrsV2' AS formal_okrs_v2,
       p #> '{okrs,0,keyResults}' AS formal_legacy_key_results,
       x.project #> '{okrs,0,keyResults}' AS source_key_results,
       x.project->'kpis' AS source_kpis,
       pd.version AS plan_version, pd.adopted, pd.started, pd.ai_draft->'executionStartable' AS execution_startable,
       pd.ai_draft->'section4'->'financeItems' AS proposed_finance_items,
       pd.ai_draft->'section3'->'kpis' AS proposed_kpis
FROM scope sc
JOIN public.strategy_data s ON s.id=sc.strategy_id AND s.company_id=sc.company_id
JOIN public.stage3_strategy_books b ON b.strategy_id=s.id AND b.company_id=s.company_id
CROSS JOIN targets t
CROSS JOIN LATERAL jsonb_array_elements(s.departments) d
CROSS JOIN LATERAL jsonb_array_elements(d->'projects') p
JOIN source x ON x.project_id=t.project_id AND x.candidate_id=t.candidate_id
LEFT JOIN public.stage4_plan_documents pd ON pd.company_id=s.company_id AND pd.strategy_id=s.id AND pd.project_id=t.project_id
WHERE p->>'id'=t.project_id
ORDER BY t.project_id;

-- Expected: exactly two rows, revision 512, 3 source KRs each, formal okrsV2=[] and
-- old keyResults containing only '[object Object]'. Review the plan fields before repair.

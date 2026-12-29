-- 対象施策だけを確認する読み取り専用SQL。石原が本番SQL Editorで実行する。
-- strategy_data / stage4_plan_documents の内容を更新しない。
begin transaction read only;

-- A. 会社・正式プロジェクトを特定し、STAGE3正式データに保存された候補を返す。
-- company_name と project_title は完全一致。複数行ならIDを確認してから次の結果を見る。
with target as (
  select c.id as company_id, sd.id as strategy_id, d.value as department,
         p.value as project, d.ordinality as department_index, p.ordinality as project_index
  from public.companies c
  join public.strategy_data sd on sd.company_id = c.id
  cross join lateral jsonb_array_elements(coalesce(sd.departments, '[]'::jsonb))
    with ordinality as d(value, ordinality)
  cross join lateral jsonb_array_elements(coalesce(d.value->'projects', '[]'::jsonb))
    with ordinality as p(value, ordinality)
  where c.name = '日本製罐株式会社'
    and p.value->>'title' = '既存18L缶の顧客・品目別採算を分解し、品質・安定供給を守る収益条件を検証する'
)
select company_id, strategy_id, department->>'id' as department_id,
       department->>'name' as department_name, department_index, project_index,
       project->>'id' as project_id, project->>'title' as project_title,
       jsonb_build_object(
         'financeEffect', project->'financeEffect',
         'financeEffects', project->'financeEffects',
         'executionHumanInvestments', project->'executionHumanInvestments',
         'okrsV2', project->'okrsV2',
         'legacyOkrs', project->'okrs',
         'financeActuals', project->'financeActuals',
         'financeActualHistory', project->'financeActualHistory',
         'lifecycle', project->'lifecycle',
         'planStatus', project->'planStatus',
         'ownerUserId', project->'ownerUserId'
       ) as stage3_formal_project_data
from target;

-- B. 同じ会社・戦略・正式project_idに紐づくSTAGE4計画書の状態だけを確認する。
-- stage4_plan_documents が未導入なら、relation does not exist となるため、このSELECTだけ省略する。
with target as (
  select c.id as company_id, sd.id as strategy_id, p.value->>'id' as project_id
  from public.companies c
  join public.strategy_data sd on sd.company_id = c.id
  cross join lateral jsonb_array_elements(coalesce(sd.departments, '[]'::jsonb)) d(value)
  cross join lateral jsonb_array_elements(coalesce(d.value->'projects', '[]'::jsonb)) p(value)
  where c.name = '日本製罐株式会社'
    and p.value->>'title' = '既存18L缶の顧客・品目別採算を分解し、品質・安定供給を守る収益条件を検証する'
)
select t.company_id, t.strategy_id, t.project_id,
       doc.status, doc.version, doc.adopted, doc.started, doc.start_info, doc.updated_at
from target t
left join public.stage4_plan_documents doc
  on doc.company_id = t.company_id and doc.strategy_id = t.strategy_id and doc.project_id = t.project_id;

rollback;

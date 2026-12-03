/* eslint-disable @typescript-eslint/no-explicit-any -- 検証用のスタブ・検証用の読み込みで、本番の型を持たない */
/* 検証用：計画書のAPIを、隔離DB（PGlite）の環境で動かす。本番には接続しない。
 * 実施事項が2件の計画書を用意する（「試作品評価」「顧客ヒアリング」）。 */
import { createTestEnv, IDS } from '../../db/testEnv';
import { STAGE3_SNAPSHOT_STRATEGIES } from '@/lib/stage4/planView/fixtures/stage3Snapshot';

export async function startPlanApi() {
  const env = await createTestEnv({ apiEnabled: true });
  const snap = JSON.parse(JSON.stringify(STAGE3_SNAPSHOT_STRATEGIES[0]));
  const dept = snap.departments.find((d: any) => Array.isArray(d.projects) && d.projects.length > 0);
  const project = dept.projects[0];
  const headers = { 'content-type': 'application/json', authorization: `Bearer test:${IDS.alice}` };

  project.okrsV2 = [
    ...(project.okrsV2 ?? []),
    { id: 'kr-renew-count', label: '更新案内の送付件数', target: 100, unit: '件', due: '2027-03', owner: null },
  ];
  await env.setStrategyA(snap.departments);
  const gen = await env.handle(
    new Request('http://local/api/stage4/plan-documents/generate', {
      method: 'POST',
      headers,
      body: JSON.stringify({ companyId: IDS.companyA, strategyId: IDS.strategyA, projectId: project.id }),
    }),
  );
  if (gen.status !== 200 && gen.status !== 201) throw new Error(`計画書の作成に失敗: ${gen.status}`);

  const rows = await env.sql('select ai_draft from stage4_plan_documents where project_id = $1', [project.id]);
  const draft: any = rows[0].ai_draft;
  const plan = draft.plan ?? draft;
  const generated: any[] = plan.section2?.actions ?? [];
  if (generated.length < 2) throw new Error('実施事項が2件未満の計画は、検証の案件にできません');
  plan.section2 = {
    ...(plan.section2 ?? {}),
    actions: [
      { ...generated[0], order: 1, title: '試作品評価', dueYm: '2026-09' },
      { ...generated[1], order: 2, title: '顧客ヒアリング', dueYm: '2026-10' },
    ],
  };
  await env.sql('update stage4_plan_documents set ai_draft = $1::jsonb, version = version + 1 where project_id = $2', [JSON.stringify(draft), project.id]);

  // 画面の店舗には、この計画の案件だけを置く（案件が一つに決まる）
  const storeDepartments = [{ ...dept, projects: [project] }];
  return { env, projectId: project.id as string, storeDepartments };
}

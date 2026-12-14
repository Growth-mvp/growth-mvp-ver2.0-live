/* eslint-disable @typescript-eslint/no-explicit-any -- 検証用の読み込みで、本番の型を持たない */
/* 検証用：計画書のAPIを、隔離DB（PGlite）の環境で動かす。本番には接続しない。
 * 施策A（既存の保守契約更新）：担当者は一般社員のalice。実行を開始できる（オプション）。実施事項は「試作品評価」「顧客ヒアリング」の2件。
 * 施策B（オプション）：同じ担当者で、実行を開始していない。 */
import { createTestEnv, IDS } from '../../db/testEnv';
import { STAGE3_SNAPSHOT_STRATEGIES } from '@/lib/stage4/planView/fixtures/stage3Snapshot';
import { authorizeKrActual } from '@/lib/stage5/krActualAuthorize';

export const ADMIN_USER_ID = '00000000-0000-4000-8000-0000000ad00d';
const STRATEGY_A = IDS.strategyA;
const COMPANY_A = IDS.companyA;
const KR_COUNT_A = 'kr-renew-count';
const KR_COUNT_B = 'kr-count-b';
const kpiOf = (key: string, label: string, target: number) => ({
  key,
  kind: 'COMPANY_RESULT',
  label,
  target,
  unit: '件',
  targetBasis: 'AI_PROVISIONAL',
  due: '2027-03',
  owner: null,
  measurement: '件数の月次集計（検証用の架空値）',
  supportsActionOrders: [1],
});
const COUNT_KR = (id: string) => ({ id, label: '更新案内の送付件数', target: 100, unit: '件', due: '2027-03', owner: null });

export type StartOptions = { started?: boolean; twoProjects?: boolean };

export async function startPlanApi(opts: StartOptions = {}) {
  const env = await createTestEnv({ apiEnabled: true });
  await env.sql(
    `insert into company_members (company_id, user_id, role) values ($1, $2, 'admin')`,
    [COMPANY_A, ADMIN_USER_ID],
  );
  const snap = JSON.parse(JSON.stringify(STAGE3_SNAPSHOT_STRATEGIES[0]));
  const dept = snap.departments.find((d: any) => Array.isArray(d.projects) && d.projects.length > 0);
  const project = dept.projects[0];
  const second = opts.twoProjects ? dept.projects[1] : null;
  const headers = { 'content-type': 'application/json', authorization: `Bearer test:${IDS.alice}` };
  const writerHeaders = { 'content-type': 'application/json', authorization: `Bearer test:${IDS.manager}` };

  project.ownerUserId = IDS.alice;
  project.ownerName = '鈴木一郎（仮）';
  project.okrsV2 = [...(project.okrsV2 ?? []), COUNT_KR(KR_COUNT_A)];
  if (second) {
    second.ownerUserId = IDS.alice;
    second.ownerName = '鈴木一郎（仮）';
    second.okrsV2 = [...(second.okrsV2 ?? []), COUNT_KR(KR_COUNT_B)];
  }
  await env.setStrategyA(snap.departments);

  const generate = async (projectId: string) => {
    const gen = await env.handle(
      new Request('http://local/api/stage4/plan-documents/generate', {
        method: 'POST',
        headers: writerHeaders,
        body: JSON.stringify({ companyId: IDS.companyA, strategyId: IDS.strategyA, projectId }),
      }),
    );
    if (gen.status !== 200 && gen.status !== 201) throw new Error(`計画書の作成に失敗: ${gen.status}`);
  };

  await generate(project.id);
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
  if (opts.twoProjects) plan.section3 = { ...(plan.section3 ?? {}), kpis: [kpiOf('A1', '更新案内の送付件数', 100), kpiOf('A2', '解約防止の件数', 20)] };
  await env.sql('update stage4_plan_documents set ai_draft = $1::jsonb, version = version + 1 where project_id = $2', [JSON.stringify(draft), project.id]);

  if (second) {
    await generate(second.id);
    const rowsB = await env.sql('select ai_draft from stage4_plan_documents where project_id = $1', [second.id]);
    const draftB: any = rowsB[0].ai_draft;
    const planB = draftB.plan ?? draftB;
    planB.section3 = { ...(planB.section3 ?? {}), kpis: [kpiOf('A1', '更新案内の送付件数', 50)] };
    await env.sql('update stage4_plan_documents set ai_draft = $1::jsonb, version = version + 1 where project_id = $2', [JSON.stringify(draftB), second.id]);
  }

  if (opts.started) {
    await startPlanOf(env, project.id, writerHeaders);
  }

  const visibleIds = second ? [project.id, second.id] : [project.id];
  const storeDepartments = [{ ...dept, projects: [project, ...(second ? [second] : [])] }];
  return {
    env,
    projectId: project.id as string,
    notStartedProjectId: (second?.id as string | undefined) ?? null,
    visibleIds,
    storeDepartments,
    authorize: (args: { userId: string; companyId: string; strategyId: string; projectId: string; asOfYm: string }) =>
      authorizeKrForHarness(env, args),
  };
}

/* 採用し、実行を開始する（STAGE4の遷移と同じ。実行責任者が無ければ、利用者の入力として確定する） */
async function startPlanOf(env: any, projectId: string, headers: Record<string, string>) {
  const call = async (action: string, body: Record<string, unknown> = {}) => {
    const row = (await env.sql('select version from stage4_plan_documents where project_id = $1', [projectId]))[0];
    const res = await env.handle(
      new Request('http://local/api/stage4/plan-documents/transition', {
        method: 'POST',
        headers,
        body: JSON.stringify({ companyId: IDS.companyA, strategyId: STRATEGY_A, projectId, expectedVersion: row.version, action, ...body }),
      }),
    );
    return res.json() as Promise<{ status: string; blockers?: string[] }>;
  };
  const adopted = await call('ADOPT');
  if (adopted.status !== 'OK') throw new Error(`採用に失敗: ${adopted.status} ${adopted.blockers?.join(' / ')}`);
  let started = await call('START');
  if (started.status !== 'OK') {
    // 実行責任者の確定（利用者の入力）。修正の内容と版番号を、同時に1つ進める（保存の規則どおり）
    await env.sql(
      `update stage4_plan_documents set user_edits = coalesce(user_edits, '{}'::jsonb) || '{"responsible":"鈴木一郎（仮）"}'::jsonb, version = version + 1 where project_id = $1`,
      [projectId],
    );
    started = await call('START');
  }
  if (started.status !== 'OK') throw new Error(`開始に失敗: ${started.status} ${started.blockers?.join(' / ')}`);
}

/* 検証用の承認の判定：本番と同じ判定（authorizeKrActual）を、隔離DBの表の内容で行う */
async function authorizeKrForHarness(
  env: any,
  args: { userId: string; companyId: string; strategyId: string; projectId: string; asOfYm: string },
) {
  const rows = await env.sql('select role from company_members where company_id = $1 and user_id = $2', [args.companyId, args.userId]);
  const role: string | null = rows[0]?.role ?? null;
  if (!role) return { ok: false as const, reason: 'forbidden' };
  const admin = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const chain: any = {
        select() {
          return chain;
        },
        eq(col: string, val: unknown) {
          filters[col] = val;
          return chain;
        },
        async maybeSingle() {
          if (table === 'strategy_data') {
            const r = await env.strategyRow(String(filters.id));
            return { data: { departments: r.departments }, error: null };
          }
          if (table === 'stage4_plan_documents') {
            const r = await env.sql(
              'select start_info from stage4_plan_documents where company_id = $1 and strategy_id = $2 and project_id = $3',
              [filters.company_id, filters.strategy_id, filters.project_id],
            );
            return { data: r[0] ?? null, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
  };
  return authorizeKrActual(admin, { userId: args.userId, role, companyId: args.companyId, strategyId: args.strategyId, projectId: args.projectId, asOfYm: args.asOfYm });
}

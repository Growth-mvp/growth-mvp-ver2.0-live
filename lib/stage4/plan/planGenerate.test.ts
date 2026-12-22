import { STAGE3_SNAPSHOT_STRATEGIES } from '@/lib/stage4/planView/fixtures/stage3Snapshot';
import { createMockModel } from './mockGenerate';
import { generatePlanDraft, generateWorkingPlan, previewPlanDraft, type GenerateDeps } from './planGenerate';
import type { GatewayResult, PlanGateway, ServiceContext } from './planService';
import type { PlanDocRecord } from './planDocumentStore';
import type { RawPlanInput, RawPlanStrategy } from './source';
import type { PlanDraft } from './types';

const CO = 'fict-co-a';
const ST = 'fict-strategy-a';
const RENEWAL = 'fict-proj-renewal';
const rec = (status: PlanDocRecord['status'], version = 1): PlanDocRecord => ({
  key: { companyId: CO, strategyId: ST, projectId: RENEWAL },
  version,
  aiDraft: { x: 1 },
  userEdits: {},
  adopted: false,
  updatedAt: '2026-11-10T00:00:00.000Z',
  updatedBy: 'u',
  status,
  adoption: null,
  startInfo: null,
});

function strategyRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base = JSON.parse(JSON.stringify(STAGE3_SNAPSHOT_STRATEGIES[0])) as Record<string, unknown>;
  return { ...base, ...overrides };
}

type Calls = { claim: number; complete: number; fail: number };
function gateway(opts: { role?: string | null; row?: Record<string, unknown> | null; findPlan?: PlanGateway['findPlan']; claim?: 'claimed' | GatewayResult<never> | { existing: PlanDocRecord }; claimSeq?: Array<'claimed' | { existing: PlanDocRecord }>; complete?: PlanDocRecord | null } = {}) {
  const calls: Calls = { claim: 0, complete: 0, fail: 0 };
  let completed: Record<string, unknown> | null = null;
  const ok = <T,>(value: T): GatewayResult<T> => ({ ok: true, value });
  const g = {
    membershipRole: async () => ok(opts.role === undefined ? 'member' : opts.role),
    findPlan: opts.findPlan ?? (async () => ok(rec('DRAFT'))),
    readStrategyRow: async () => ok(opts.row === undefined ? strategyRow() : opts.row),
    claimGeneration: async () => {
      calls.claim += 1;
      const c = opts.claimSeq?.shift() ?? opts.claim ?? 'claimed';
      if (c === 'claimed') return ok({ claimed: true as const, record: rec('GENERATING') });
      if (typeof c === 'object' && 'existing' in c) return ok({ claimed: false as const, existing: c.existing });
      return c as GatewayResult<never>;
    },
    completeGeneration: async (_k: unknown, _u: unknown, aiDraft: Record<string, unknown>) => {
      calls.complete += 1;
      completed = aiDraft;
      return ok(opts.complete === undefined ? rec('DRAFT') : opts.complete);
    },
    failGeneration: async () => {
      calls.fail += 1;
      return ok(rec('GENERATION_FAILED'));
    },
  } as unknown as PlanGateway;
  return { g, calls, completed: () => completed };
}

const ctxOf = (g: PlanGateway): ServiceContext => ({ userId: 'u-1', gateway: g });
const deps = (over: Partial<GenerateDeps> = {}): GenerateDeps => ({
  now: () => '2026-11-10T00:00:00.000Z',
  currentYm: () => '2026-11',
  mapStrategy: (row) => row as unknown as RawPlanStrategy,
  modelFor: async (raw) => {
    const mock = createMockModel(raw);
    return async (prompt) => mock(prompt);
  },
  ...over,
});
const args = { companyId: CO, strategyId: ST, projectId: RENEWAL, companyName: '架空' };

describe('実行計画書の生成（サーバーの経路）', () => {
  it('権利を取り、モデルを1回呼び、草案を保存して返す（サーバーが作った草案だと分かる）', async () => {
    const t = gateway();
    let modelCalls = 0;
    const out = await generatePlanDraft(
      ctxOf(t.g),
      args,
      deps({
        modelFor: async (raw) => {
          const mock = createMockModel(raw);
          return async (prompt) => {
            modelCalls += 1;
            return mock(prompt);
          };
        },
      })
    );
    expect(out.status).toBe('CREATED');
    expect(modelCalls).toBe(1);
    expect(t.calls).toEqual({ claim: 1, complete: 1, fail: 0 });
    const draft = t.completed() as { rawOutput: string; generatedBy: string };
    expect(typeof draft.rawOutput).toBe('string');
    expect(draft.generatedBy).toBe('SERVER');
  });

  it('草案が既にあれば、AIを呼ばずに既存の草案を返す（再生成しない）', async () => {
    const existing = rec('DRAFT');
    const t = gateway({ claim: { existing } });
    let modelCalls = 0;
    const out = await generatePlanDraft(ctxOf(t.g), args, deps({ modelFor: async () => { modelCalls += 1; throw new Error('not called'); } }));
    expect(out).toEqual({ status: 'EXISTS', record: existing });
    expect(modelCalls).toBe(0);
    expect(t.calls.complete).toBe(0);
  });

  it('他の社員が生成中なら、二重に呼ばない（IN_PROGRESS）', async () => {
    const t = gateway({ claim: { existing: rec('GENERATING') } });
    const out = await generatePlanDraft(ctxOf(t.g), args, deps({ modelFor: async () => { throw new Error('not called'); } }));
    expect(out.status).toBe('IN_PROGRESS');
    expect(t.calls.fail).toBe(0);
  });

  it('作成中のまま古くなった行（打ち切られた生成の残り）は、失敗として閉じてから、もう一度作る', async () => {
    const stale = { ...rec('GENERATING'), updatedAt: '2026-11-09T00:00:00.000Z' };
    const t = gateway({ claimSeq: [{ existing: stale }, 'claimed'] });
    const out = await generatePlanDraft(ctxOf(t.g), args, deps());
    expect(out.status).toBe('CREATED');
    expect(t.calls.fail).toBe(1);
    expect(t.calls.claim).toBe(2);
  });

  it('所属していなければ DENIED（権利も取らず、AIも呼ばない）', async () => {
    const t = gateway({ role: null });
    const out = await generatePlanDraft(ctxOf(t.g), args, deps());
    expect(out.status).toBe('DENIED');
    expect(t.calls.claim).toBe(0);
  });

  it('戦略が無い、またはプロジェクトが戦略に無ければ NOT_FOUND（権利も取らない）', async () => {
    expect((await generatePlanDraft(ctxOf(gateway({ row: null }).g), args, deps())).status).toBe('NOT_FOUND');
    expect((await generatePlanDraft(ctxOf(gateway().g), { ...args, projectId: 'no-such' }, deps())).status).toBe('NOT_FOUND');
  });

  it('SWOTが未入力なら、理由を返し、権利も取らない（AIに内容を創作させない）', async () => {
    const t = gateway({ row: strategyRow({ strength: '' }) });
    const out = await generatePlanDraft(ctxOf(t.g), args, deps());
    expect(out.status === 'INVALID' && out.messages[0]).toContain('STAGE2のSWOT（強み）が未入力');
    expect(t.calls.claim).toBe(0);
  });

  it('モデルの呼び出しが失敗したら、生成の失敗として記録し、草案は作らない', async () => {
    const t = gateway();
    const out = await generatePlanDraft(ctxOf(t.g), args, deps({ modelFor: async () => async () => { throw new Error('boom'); } }));
    expect(out.status).toBe('MODEL_FAILED');
    expect(t.calls.fail).toBe(1);
    expect(t.calls.complete).toBe(0);
  });

  it('モデルの出力が計画として検証できなければ、草案は作らず、理由を返す', async () => {
    const t = gateway();
    const out = await generatePlanDraft(ctxOf(t.g), args, deps({ modelFor: async () => async () => ({ text: 'not json' }) }));
    expect(out.status).toBe('INVALID');
    expect(t.calls.fail).toBe(1);
    expect(t.calls.complete).toBe(0);
  });

  it('同じIDのプロジェクトが複数あれば、別の案件の計画と混ざらないよう生成せず、権利も取らない', async () => {
    const row = strategyRow();
    const depts = row.departments as Array<{ projects: Array<Record<string, unknown>> }>;
    depts[depts.length - 1].projects.push({ id: RENEWAL, title: '同じIDの別案件', okrs: [] });
    const t = gateway({ row });
    const out = await generatePlanDraft(ctxOf(t.g), args, deps());
    expect(out.status).toBe('INVALID');
    expect(t.calls.claim).toBe(0);
  });
});

describe('KPIの単位が未設定の場合', () => {
  const renewalKpis = (row: Record<string, unknown>) => {
    const depts = row.departments as Array<{ projects: Array<{ id: string; okrsV2: Array<Record<string, unknown>> }> }>;
    return depts.flatMap((d) => d.projects).find((p) => p.id === RENEWAL)!.okrsV2;
  };

  it('単位が空でも草案を作り、単位は補わず空のまま残す', async () => {
    const row = strategyRow();
    renewalKpis(row).forEach((k) => (k.unit = ''));
    const t = gateway({ row });
    const out = await generatePlanDraft(ctxOf(t.g), args, deps());
    expect(out.status).toBe('CREATED');
    const plan = (t.completed() as { plan: { section3: { protectedKpis: Array<{ unit: string }> } } }).plan;
    expect(plan.section3.protectedKpis.length).toBeGreaterThan(0);
    expect(plan.section3.protectedKpis.every((k) => k.unit === '')).toBe(true);
  });

  it('KPIの名称などに不備があれば、どのKPIの何かを示し、草案は作らない', async () => {
    const row = strategyRow();
    renewalKpis(row)[0].label = '';
    const t = gateway({ row });
    const out = await generatePlanDraft(ctxOf(t.g), args, deps());
    expect(out.status).toBe('INVALID');
    expect(out.status === 'INVALID' && out.messages[0]).toContain('KPI 1件目の名称');
    expect(t.calls.fail).toBe(1);
    expect(t.calls.complete).toBe(0);
  });
});

describe('再生成のプレビュー（保存しない）', () => {
  it('新しい案を返すが、権利も取らず、何も書かない（既存の草案は変えない）', async () => {
    const t = gateway({ claim: { existing: rec('DRAFT') } });
    const out = await previewPlanDraft(ctxOf(t.g), args, deps());
    expect(out.status).toBe('PREVIEW');
    if (out.status === 'PREVIEW') expect(out.draft.generatedBy).toBe('SERVER');
    expect(t.calls.claim).toBe(0);
    expect(t.calls.complete).toBe(0);
    expect(t.calls.fail).toBe(0);
  });

  it('モデルが失敗しても、保存された計画書の状態は変えない（失敗の記録もしない）', async () => {
    const t = gateway({ claim: { existing: rec('DRAFT') } });
    const out = await previewPlanDraft(
      ctxOf(t.g),
      args,
      deps({ modelFor: async () => async () => { throw new Error('boom'); } })
    );
    expect(out.status).toBe('MODEL_FAILED');
    expect(t.calls.fail).toBe(0);
    expect(t.calls.complete).toBe(0);
  });

  it('モデルの出力が検証できなければ、理由だけを返し、何も書かない', async () => {
    const t = gateway();
    const out = await previewPlanDraft(
      ctxOf(t.g),
      args,
      deps({ modelFor: async () => async () => ({ text: '{}', finishReason: 'stop', model: 'x' }) })
    );
    expect(out.status).toBe('INVALID');
    expect(t.calls.claim).toBe(0);
    expect(t.calls.fail).toBe(0);
  });

  it('生成中に計画書versionが変わったら、古い内容に署名せずCONFLICTを返す', async () => {
    let reads = 0;
    const t = gateway({ findPlan: async () => ({ ok: true, value: rec('DRAFT', ++reads === 1 ? 1 : 2) }) });
    const out = await previewPlanDraft(ctxOf(t.g), args, deps());
    expect(out).toEqual({ status: 'CONFLICT' });
    expect(reads).toBe(2);
  });

  it('所属していなければ DENIED（AIも呼ばない）', async () => {
    const t = gateway({ role: null });
    const out = await previewPlanDraft(ctxOf(t.g), args, deps({ modelFor: async () => { throw new Error('not called'); } }));
    expect(out.status).toBe('DENIED');
  });
});

test('STAGE3の未採用施策を既存の計画エンジンで草案にし、実行可能な計画にはしない', async () => {
  const candidateId = 'np-12345678';
  const strategy = strategyRow() as unknown as RawPlanStrategy;
  const department = strategy.departments?.[0];
  if (!department) throw new Error('Missing fixture department');
  const project = { id: candidateId, title: '保守契約の採算改善', description: '採算の内訳を見直す' };
  const raw = {
    strategy: { ...strategy, departments: [{ ...department, projects: [project] }] },
    membershipCompanyId: CO, requestedStrategyId: ST, requestedProjectId: candidateId, currentYm: '2026-12',
  };
  const generated = await generateWorkingPlan(raw, { companyName: '評価用企業', departmentName: department.name }, {
    now: () => '2026-12-22T00:00:00Z', currentYm: () => raw.currentYm,
    mapStrategy: () => raw.strategy,
    modelFor: async (input) => createMockModel(input),
  });
  expect(generated.ok).toBe(true);
  if (!generated.ok) throw new Error(generated.message);
  expect(generated.bundle).toMatchObject({ caseId: 'autopilot:np-12345678', executionStartable: false, rawOutput: '' });
  expect(generated.bundle.plan).toBeTruthy();
});

describe('AutoPilotの実行計画に追加されたKPIの期限', () => {
  function modelWithEarlyKpi(actionOrders: number[]) {
    return async (raw: RawPlanInput) => {
      const mock = createMockModel(raw);
      return async (prompt: string) => {
        const reply = await mock(prompt);
        const plan: PlanDraft = JSON.parse(reply.text);
        plan.section3.kpis = [{
          key: 'A1', kind: 'LEADING', label: '保守手順の確認件数',
          target: 4, unit: '件', targetBasis: 'AI_PROVISIONAL',
          due: plan.section2.actions[0].dueYm, owner: null,
          measurement: '保守手順の確認記録を集計する', supportsActionOrders: actionOrders,
        }];
        return { ...reply, text: JSON.stringify(plan) };
      };
    };
  }

  const workingInput = (): RawPlanInput => ({
    strategy: strategyRow() as unknown as RawPlanStrategy,
    membershipCompanyId: CO, requestedStrategyId: ST, requestedProjectId: RENEWAL, currentYm: '2026-11',
  });
  const scope = { companyName: '架空', departmentName: '既存部門' };

  it('追加KPIの期限だけを最も遅い関連行動に合わせ、1回のモデル呼び出しで保存可能な草案にする', async () => {
    const raw = workingInput();
    const modelWithKpi = await modelWithEarlyKpi([3, 1, 2])(raw);
    const model = jest.fn(modelWithKpi);
    const outcome = await generateWorkingPlan(raw, scope, deps({ modelFor: async () => model }));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.message);
    expect(model).toHaveBeenCalledTimes(1);
    const original: PlanDraft = JSON.parse((await modelWithKpi('')).text);
    const plan = outcome.bundle.plan as import('./types').AssembledPlan;
    expect(plan.section2).toEqual(original.section2);
    expect(plan.section3.proposedKpis).toEqual([{ ...original.section3.kpis[0], due: original.section2.actions[2].dueYm }]);
    const baseline = await generateWorkingPlan(raw, scope, deps());
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) throw new Error(baseline.message);
    expect(plan.section3.protectedKpis).toEqual((baseline.bundle.plan as import('./types').AssembledPlan).section3.protectedKpis);
    expect(outcome.bundle.issues).toEqual(expect.arrayContaining([expect.objectContaining({
      code: 'AUTOPILOT_KPI_DUE_ALIGNED', path: 'section3.A1',
    })]));
  });

  it('存在しない行動への参照があれば、期限の調整だけで通過させない', async () => {
    const outcome = await generateWorkingPlan(workingInput(), scope, deps({ modelFor: modelWithEarlyKpi([3, 9]) }));
    expect(outcome).toMatchObject({ ok: false, message: expect.stringContaining('存在しない行動 9') });
  });

  it('通常の実行計画生成では同じ期限矛盾を引き続き検証エラーにする', async () => {
    const target = gateway();
    const outcome = await generatePlanDraft(ctxOf(target.g), args, deps({ modelFor: modelWithEarlyKpi([3]) }));
    expect(outcome).toMatchObject({ status: 'INVALID', cause: 'VALIDATION', messages: expect.arrayContaining([
      'KPIの期限が、それを支える行動の期限より前',
    ]) });
    expect(target.calls.complete).toBe(0);
  });
});

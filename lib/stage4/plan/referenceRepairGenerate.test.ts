import { STAGE3_SNAPSHOT_STRATEGIES } from '@/lib/stage4/planView/fixtures/stage3Snapshot';
import { createMockModel } from './mockGenerate';
import { generatePlanDraft, previewPlanDraft, type GenerateDeps } from './planGenerate';
import type { GatewayResult, PlanGateway, ServiceContext } from './planService';
import type { PlanDocRecord } from './planDocumentStore';
import type { RawPlanInput, RawPlanStrategy } from './source';

/* 生成・再生成の経路で、参照IDの誤りを1回だけ直し、直らなければ既存の計画書を変えずに案内を返す（モックによる回帰テスト） */

const CO = 'fict-co-a';
const ST = 'fict-strategy-a';
const RENEWAL = 'fict-proj-renewal';
const GUIDANCE = 'AIが作成した計画書の整合性を確認できませんでした。もう一度生成してください。既存の計画書は変更されていません。';

const rec = (status: PlanDocRecord['status']): PlanDocRecord => ({
  key: { companyId: CO, strategyId: ST, projectId: RENEWAL },
  version: 1,
  aiDraft: { x: 1 },
  userEdits: {},
  adopted: false,
  updatedAt: '2026-11-10T00:00:00.000Z',
  updatedBy: 'u',
  status,
  adoption: null,
  startInfo: null,
});

const strategyRow = (): Record<string, unknown> => JSON.parse(JSON.stringify(STAGE3_SNAPSHOT_STRATEGIES[0])) as Record<string, unknown>;

function gateway() {
  const calls = { claim: 0, complete: 0, fail: 0 };
  let completed: Record<string, unknown> | null = null;
  const ok = <T,>(value: T): GatewayResult<T> => ({ ok: true, value });
  const g = {
    membershipRole: async () => ok('member'),
    findPlan: async () => ok(rec('DRAFT')),
    readStrategyRow: async () => ok(strategyRow()),
    claimGeneration: async () => {
      calls.claim += 1;
      return ok({ claimed: true as const, record: rec('GENERATING') });
    },
    completeGeneration: async (_k: unknown, _u: unknown, aiDraft: Record<string, unknown>) => {
      calls.complete += 1;
      completed = aiDraft;
      return ok(rec('DRAFT'));
    },
    failGeneration: async () => {
      calls.fail += 1;
      return ok(rec('GENERATION_FAILED'));
    },
  } as unknown as PlanGateway;
  return { g, calls, completed: () => completed };
}

const ctxOf = (g: PlanGateway): ServiceContext => ({ userId: 'u-1', gateway: g });
const args = { companyId: CO, strategyId: ST, projectId: RENEWAL, companyName: '架空' };

/* 模擬のモデル：各呼び出しで、正しい出力（mock）を加工したものを順に返す。足りなければ失敗させる */
type Step = (base: Record<string, any>) => Record<string, any>;
function scriptedDeps(steps: Step[]) {
  const queue = [...steps];
  const prompts: string[] = [];
  const modelFor = async (raw: RawPlanInput) => {
    const base = JSON.parse((await createMockModel(raw)('')).text) as Record<string, any>;
    return async (prompt: string) => {
      prompts.push(prompt);
      const step = queue.shift();
      if (!step) throw new Error('unexpected model call');
      return { text: JSON.stringify(step(JSON.parse(JSON.stringify(base)))) };
    };
  };
  const deps: GenerateDeps = {
    now: () => '2026-11-10T00:00:00.000Z',
    currentYm: () => '2026-11',
    mapStrategy: (row) => row as unknown as RawPlanStrategy,
    modelFor,
  };
  return { deps, prompts };
}

const original: Step = (base) => base;
/* 存在しない参照IDを、現状の主張に付けた出力 */
const broken: Step = (base) => {
  base.section1.customerProblem.basis = 'STAGE_DATA';
  base.section1.customerProblem.sourceRefs = ['S3-STORY-4'];
  return base;
};

describe('生成：参照IDの誤りの自動修正', () => {
  let errorSpy: jest.SpyInstance;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => errorSpy.mockRestore());

  it('②修正で直れば、草案を保存する（修正の記録は草案の検証の結果に残る）', async () => {
    const t = gateway();
    const s = scriptedDeps([broken, original]);
    const out = await generatePlanDraft(ctxOf(t.g), args, s.deps);
    expect(out.status).toBe('CREATED');
    expect(s.prompts).toHaveLength(2);
    expect(t.calls.complete).toBe(1);
    const issues = (t.completed()?.issues ?? []) as Array<{ code: string }>;
    expect(issues.map((i) => i.code)).toContain('REF_REPAIRED');
  });

  it('①正常な生成では、AIを1回だけ呼び、保存する', async () => {
    const t = gateway();
    const s = scriptedDeps([original]);
    const out = await generatePlanDraft(ctxOf(t.g), args, s.deps);
    expect(out.status).toBe('CREATED');
    expect(s.prompts).toHaveLength(1);
    expect(t.calls.complete).toBe(1);
  });

  it('⑤修正後も直らなければ、草案は作らず、利用者には整合性の案内だけを返す（既存の計画書は変えない）', async () => {
    const t = gateway();
    const s = scriptedDeps([broken, broken]);
    const out = await generatePlanDraft(ctxOf(t.g), args, s.deps);
    expect(out).toEqual({ status: 'INVALID', messages: [GUIDANCE], cause: 'VALIDATION' });
    expect(s.prompts).toHaveLength(2);
    expect(t.calls.complete).toBe(0);
    expect(t.calls.fail).toBe(1);
  });

  it('⑤案内には、技術的な参照IDや検証のコードを出さない（開発者向けログには残す）', async () => {
    const t = gateway();
    const s = scriptedDeps([broken, broken]);
    const out = await generatePlanDraft(ctxOf(t.g), args, s.deps);
    expect(out.status === 'INVALID' ? out.messages.join(' ') : '').not.toMatch(/S3-STORY-4|SOURCE_REF_UNKNOWN|入力にない参照/);
    const logged = errorSpy.mock.calls.map((c) => String(c.join(' '))).join('\n');
    expect(logged).toContain('reference unresolved');
    expect(logged).toContain('S3-STORY-4');
  });

  it('⑥修正は最大1回。修正後も不正なら、AIは2回しか呼ばない', async () => {
    const t = gateway();
    const s = scriptedDeps([broken, broken]);
    await generatePlanDraft(ctxOf(t.g), args, s.deps);
    expect(s.prompts).toHaveLength(2);
  });
});

describe('再生成のプレビュー：参照IDの誤りの自動修正', () => {
  let errorSpy: jest.SpyInstance;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => errorSpy.mockRestore());

  it('修正で直れば、新しい案を返す（保存はしない）', async () => {
    const t = gateway();
    const s = scriptedDeps([broken, original]);
    const out = await previewPlanDraft(ctxOf(t.g), args, s.deps);
    expect(out.status).toBe('PREVIEW');
    expect(t.calls.claim).toBe(0);
    expect(t.calls.complete).toBe(0);
  });

  it('⑤修正後も直らなければ、案内だけを返し、保存された計画書には触れない', async () => {
    const t = gateway();
    const s = scriptedDeps([broken, broken]);
    const out = await previewPlanDraft(ctxOf(t.g), args, s.deps);
    expect(out).toEqual({ status: 'INVALID', messages: [GUIDANCE], cause: 'VALIDATION' });
    expect(t.calls.claim).toBe(0);
    expect(t.calls.complete).toBe(0);
    expect(t.calls.fail).toBe(0);
    expect(s.prompts).toHaveLength(2);
  });
});

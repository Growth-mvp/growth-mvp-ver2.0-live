import { STAGE3_SNAPSHOT_STRATEGIES } from '@/lib/stage4/planView/fixtures/stage3Snapshot';
import { generatePlanDraft, type GenerateDeps } from './planGenerate';
import type { GatewayResult, PlanGateway, ServiceContext } from './planService';
import type { PlanDocRecord } from './planDocumentStore';
import type { RawPlanStrategy } from './source';
import { buildPlanSource } from './source';
import { ClaimSchema, PlanSourceSchema } from './types';
import { inputIssueOf } from './inputIssue';

const CO = 'fict-co-a';
const ST = 'fict-strategy-a';
const PROJECT = 'fict-proj-renewal';
const KEY = { companyId: CO, strategyId: ST, projectId: PROJECT };
const LONG = 'あ'.repeat(800);
const ok = <T,>(value: T): GatewayResult<T> => ({ ok: true, value });
const record = (status: PlanDocRecord['status']): PlanDocRecord => ({
  key: KEY,
  version: 1,
  aiDraft: {},
  userEdits: {},
  adopted: false,
  updatedAt: '2026-11-10T00:00:00.000Z',
  updatedBy: 'u',
  status,
  adoption: null,
  startInfo: null,
});

/* 保存済みのSTAGE3の行（テスト用の架空のデータ）。文章だけを差し替えて使う */
function snapshot(edit: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const row = JSON.parse(JSON.stringify(STAGE3_SNAPSHOT_STRATEGIES[0])) as Record<string, unknown>;
  edit(row);
  return row;
}

function gateway(row: Record<string, unknown>) {
  const calls = { claim: 0, complete: 0, fail: 0 };
  const g = {
    membershipRole: async () => ok('member'),
    readStrategyRow: async () => ok(row),
    claimGeneration: async () => {
      calls.claim += 1;
      return ok({ claimed: true as const, record: record('GENERATING') });
    },
    completeGeneration: async () => {
      calls.complete += 1;
      return ok(record('DRAFT'));
    },
    failGeneration: async () => {
      calls.fail += 1;
      return ok(record('GENERATION_FAILED'));
    },
  } as unknown as PlanGateway;
  return { g, calls };
}

const deps = (modelFor: GenerateDeps['modelFor'], currentYm = '2026-11'): GenerateDeps => ({
  now: () => '2026-11-10T00:00:00.000Z',
  currentYm: () => currentYm,
  mapStrategy: (row) => row as unknown as RawPlanStrategy,
  modelFor,
});
const args = { companyId: CO, strategyId: ST, projectId: PROJECT, companyName: '架空' };

async function runWith(row: Record<string, unknown>, model: () => Promise<string>, currentYm?: string) {
  const t = gateway(row);
  let modelCalls = 0;
  const out = await generatePlanDraft(
    { userId: 'u-1', gateway: t.g } as ServiceContext,
    args,
    deps(async () => async () => {
      modelCalls += 1;
      return { text: await model() };
    }, currentYm),
  );
  return { out, modelCalls, calls: t.calls };
}

describe('上流の保存データの文字数で、計画書の入力を拒否しない（STAGE4の入力検証）', () => {
  it('SWOTの各項目が300文字を超えても、入力の検証を通過する', () => {
    const row = snapshot((r) => {
      r.opportunity = LONG;
      r.strength = LONG;
      r.weakness = LONG;
      r.threat = LONG;
    });
    expect(() => buildPlanSource({
      membershipCompanyId: CO,
      requestedStrategyId: ST,
      requestedProjectId: PROJECT,
      currentYm: '2026-11',
      strategy: row as unknown as RawPlanStrategy,
    })).not.toThrow();
  });

  it('長い文章を含んでも、AIによる実行計画の生成まで到達する（入力の拒否で止まらない）', async () => {
    const row = snapshot((r) => {
      r.opportunity = LONG;
    });
    const r = await runWith(row, async () => 'これはJSONではありません');
    expect(r.modelCalls).toBe(1);
    expect(r.out).toMatchObject({ status: 'INVALID', cause: 'VALIDATION' });
    expect(r.calls.complete).toBe(0);
  });

  it('出力用の文字数の上限は変えていない（AIの生成結果は300文字を超えると拒否される）', () => {
    expect(ClaimSchema.safeParse({ text: 'あ'.repeat(301), basis: 'STAGE_DATA', sourceRefs: [] }).success).toBe(false);
    expect(ClaimSchema.safeParse({ text: 'あ'.repeat(300), basis: 'STAGE_DATA', sourceRefs: [] }).success).toBe(true);
  });

  it('入力の上限を超える（極端に長い）文章は、原因のSTAGEと項目名を日本語で示す', () => {
    const issue = { code: 'too_big', path: ['stage2', 'swot', 'opportunity'], message: 'String must contain at most 5000 character(s)' } as never;
    const view = inputIssueOf(issue);
    expect(view.stage).toBe('STAGE2');
    expect(view.message).toContain('STAGE2の「SWOT（機会）」');
    expect(view.message).not.toContain('String must');
  });

  it('STAGE3のKPIの入力に不備があれば、KPIの番号と項目名を日本語で示す（英語の検証文は出さない）', async () => {
    const row = snapshot((r) => {
      const dept = (r.departments as Array<{ projects: Array<{ id: string; okrsV2: Array<{ label: string }> }> }>).find((d) =>
        d.projects.some((p) => p.id === PROJECT),
      )!;
      const project = dept.projects.find((p) => p.id === PROJECT)!;
      project.okrsV2[0].label = '';
    });
    const r = await runWith(row, async () => 'x');
    expect(r.out).toMatchObject({ status: 'INVALID', cause: 'INPUT' });
    const messages = (r.out as { messages: string[] }).messages;
    expect(messages.some((m) => m.includes('STAGE3の「KPI 1件目の名称」'))).toBe(true);
    expect(messages.join(' ')).not.toMatch(/String must|Required|too_small/);
    expect(r.modelCalls).toBe(0);
  });

  it('計画書の入力の形（日付など）が壊れている場合は、システム側の問題として示す', async () => {
    const r = await runWith(snapshot(() => undefined), async () => 'x', 'not-a-month');
    expect(r.out).toMatchObject({ status: 'INVALID', cause: 'INPUT' });
    const messages = (r.out as { messages: string[] }).messages;
    expect(messages.join(' ')).toContain('システム側の問題');
    expect(messages.join(' ')).not.toContain('STAGE3の「');
  });

  it('入力スキーマは、上流のデータの件数を理由に拒否しない（その他の部門は100件まで）', () => {
    const parsed = PlanSourceSchema.safeParse({
      companyId: CO,
      strategyId: ST,
      projectId: PROJECT,
      currentYm: '2026-11',
      companySummary: null,
      period: { projectDeadlineYm: null, companyEndYear: null, fiscalYearEndMonth: null },
      stage1: { financeYears: [], operatingMarginPct: null, roicPct: null, waccPct: null },
      stage2: {
        swot: { strength: 'a', weakness: 'b', opportunity: 'c', threat: 'd' },
        companyTargets: [],
        finalStory: [],
        customerValue: null,
        priorityThemes: [],
        decisionCriteria: [],
        deploymentPrinciples: [],
        evidence: [],
      },
      stage3: {
        department: { id: 'd1', name: '営業', mission: '', strategicRole: null, keyIssues: [], interDeptCollab: [], alignmentRiskPoints: [], winPatterns: [], focusLevers: [] },
        project: { id: PROJECT, title: 't', hypothesis: null, rationale: null, role: null, ownerName: null, kpis: [] },
        bridge: null,
        otherDepartments: Array.from({ length: 30 }, (_, i) => ({ id: `o${i}`, name: `部門${i}`, projects: [] })),
      },
    });
    expect(parsed.success).toBe(true);
  });
});

import { assemblePlan } from './assemble';
import { buildPlanContext, type PlanContext } from './context';
import { estimateFinanceItem, type FinanceEstimate } from './finance';
import { buildExecutionPlanPrompt, buildReferenceRepairPrompt } from './prompt';
import { buildPlanSource, type RawPlanInput } from './source';
import { PlanDraftSchema, type AssembledPlan, type PlanFinanceItem, type PlanIssue } from './types';
import { validatePlan } from './validate';
import { canonicalizeRefs } from './refs';
import { normalizeKnownDrift, type Normalization } from './normalize';

export type ExecutionPlanEngineResult = {
  ok: boolean;
  plan: AssembledPlan | null;
  estimates: FinanceEstimate[];
  issues: PlanIssue[];
  executionStartable: boolean;
  context: PlanContext | null;
  /** 検証の前に、既知の余分な項目を取り除いた記録（空なら何も取り除いていない） */
  normalizations: Normalization[];
  /** モデルの元の応答（診断用に保持する。修正をした場合は、修正後の応答） */
  rawOutput: string | null;
};

type EngineCore = Omit<ExecutionPlanEngineResult, 'normalizations' | 'rawOutput'>;

/* 参照IDの誤りの修正は1回だけ行い、生成APIの上限（300秒）に間に合うと見込める時だけ行う */
export const REPAIR_TIME_LIMIT_MS = 240_000;

function extractJson(text: string): unknown {
  const unfenced = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('JSONが見つからない');
  return JSON.parse(unfenced.slice(start, end + 1));
}

function valueAtPath(value: unknown, path: PropertyKey[]): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}

function safeTypeSummary(value: unknown): { receivedType: string; characterLength?: number } {
  if (value === undefined) return { receivedType: 'missing' };
  if (value === null) return { receivedType: 'null' };
  if (typeof value === 'string') return { receivedType: 'string', characterLength: value.length };
  if (Array.isArray(value)) return { receivedType: 'array' };
  return { receivedType: typeof value };
}

const hasReferenceError = (issues: PlanIssue[]): boolean => issues.some((i) => i.severity === 'error' && i.code === 'SOURCE_REF_UNKNOWN');

/** AutoPilotの追加KPIだけを、紐付く行動がすべて終わる最初の月に測れるよう調整する。 */
function alignWorkingKpiDueDates(plan: AssembledPlan, notes: PlanIssue[]): AssembledPlan {
  const { startYm, endYm } = plan.period;
  const inPeriod = (ym: string) => ym >= startYm && ym <= endYm;
  const actionMonths = new Map(plan.section2.actions.map(({ order, dueYm }) => [order, dueYm]));
  const proposedKpis = plan.section3.proposedKpis.map((kpi) => {
    if (!kpi.due || !inPeriod(kpi.due)) return kpi;
    let due = kpi.due;
    for (const order of kpi.supportsActionOrders) {
      const actionMonth = actionMonths.get(order);
      if (!actionMonth || !inPeriod(actionMonth)) return kpi;
      if (actionMonth > due) due = actionMonth;
    }
    if (due === kpi.due) return kpi;
    notes.push({
      severity: 'info', code: 'AUTOPILOT_KPI_DUE_ALIGNED', path: `section3.${kpi.key}`,
      message: `追加KPI「${kpi.label}」の仮期限を、最後の関連行動の期限に合わせて ${kpi.due} から ${due} に調整した`,
    });
    return { ...kpi, due };
  });
  return { ...plan, section3: { ...plan.section3, proposedKpis } };
}

/* AutoPilotの試算入力は、案件の確定済みKPIと照合できる値に限定する。
 * 確定済みKPIも達成前は仮定として、資料値や利用者が確認済みの財務効果と区別する。 */
function autoPilotFinanceItems(items: PlanFinanceItem[], ctx: PlanContext): PlanFinanceItem[] {
  if (items.length === 0) {
    return [{
      key: 'F1',
      label: '施策による売上・費用の増減を確認',
      kind: 'NOT_FINANCIAL',
      method: 'FREE',
      inputs: [{
        role: 'OTHER', label: '施策あり・なしの数量差と単価または回避可能原価',
        value: null, unit: '未設定', basis: 'UNCONFIRMED', confirmState: 'UNCONFIRMED', sourceRefs: [],
      }],
      amountBasis: 'TOTAL',
      startYm: ctx.startYm,
      endYm: null,
      sourceNote: 'この施策単体の効果を算定できる入力を確認する。',
      freeNote: '対象期間の増分数量×単価、または削減数量×回避可能原価を事業部門に確認する。',
      basedOnKpiKeys: [],
    }];
  }

  const kpisByRef = new Map(ctx.stage3Kpis
    .filter((kpi) => kpi.basis === 'USER_CONFIRMED' && kpi.target !== null && kpi.unit.trim())
    .map((kpi) => [`S3-KPI-${kpi.id}`, kpi]));

  return items.map((item): PlanFinanceItem => ({
    ...item,
    inputs: item.inputs.map((input) => {
      const ref = input.sourceRefs.length === 1 ? input.sourceRefs[0] : undefined;
      const kpi = ref ? kpisByRef.get(ref) : undefined;
      const unit = input.unit.normalize('NFKC').trim().replace('／', '/');
      const quantity = item.inputs.find((candidate) => candidate.role === 'QUANTITY');
      const validUnit = input.role === 'WIN_RATE' ? unit === '%'
        : input.role === 'AVG_DEAL' ? unit === '円/件'
        : input.role === 'UNIT_PRICE' ? !!quantity && unit === `円/${quantity.unit.normalize('NFKC').trim()}`
        : input.role === 'DIRECT_AMOUNT' ? unit === '円'
        : input.role === 'QUANTITY' || input.role === 'MEETINGS' ? !/[円%]/.test(unit)
        : true;
      const needsIncrement = input.role === 'QUANTITY' || input.role === 'MEETINGS' || input.role === 'DIRECT_AMOUNT';
      const isIncrement = !needsIncrement || /増分|追加|削減|減少|回避|差額|純増/.test(input.label);
      const inPeriod = kpi?.due && kpi.due >= item.startYm && kpi.due <= (item.endYm ?? ctx.endYm ?? item.startYm);
      if (
        inPeriod && isIncrement && item.kind !== 'NOT_FINANCIAL' && validUnit && kpi && input.value !== null &&
        kpi.target === input.value && kpi.unit.trim() === input.unit.trim() && kpi.label.trim() === input.label.trim()
      ) {
        return { ...input, basis: 'HYPOTHESIS', confirmState: 'AI_PROPOSED' };
      }
      return { ...input, value: null, basis: 'UNCONFIRMED', confirmState: 'UNCONFIRMED', sourceRefs: [] };
    }),
  }));
}

export async function runExecutionPlanEngine(args: {
  raw: RawPlanInput;
  callModel: (prompt: string) => Promise<string>;
  autoPilotWorkingDraft?: boolean;
  /** 時刻（ミリ秒）。既定は実時間。修正をするかどうかの判断に使う */
  clock?: () => number;
}): Promise<ExecutionPlanEngineResult> {
  const clock = args.clock ?? Date.now;
  const startedAt = clock();
  let rawOutput: string | null = null;
  const callModel = async (prompt: string): Promise<string> => {
    rawOutput = await args.callModel(prompt);
    return rawOutput;
  };
  const { source, scope } = buildPlanSource(args.raw);
  const ctx0 = buildPlanContext(source, scope);
  const normalizations: Normalization[] = [];
  const notes: PlanIssue[] = [];

  const firstStart = clock();
  const prompt = buildExecutionPlanPrompt(ctx0);
  const generationPrompt = args.autoPilotWorkingDraft ? `${prompt}

## AutoPilotの財務効果案
- 施策を実施しない同期間との差を対象とする。全社目標、既存事業の自然増、事業全体の平均値を施策へ配賦しない。
- 増収なら増分数量と単価、削減なら回避できる費用に対応する数量と単価を示す。通常の売上目標や余った工数をそのまま金額にしない。
- 数字を使えるのは、この案件に登録された確定済みKPIが必要な値を明示する場合。目標は仮定として扱い、入力の label、value、unit はKPIと一致させ、該当の S3-KPI 参照だけを付ける。
- 不明な数量・価格・増分費用・投資見積は null。売上だけ算定可能なら売上のみ扱い、営業利益に必要な追加原価・追加費用は確認事項に残す。
- 金額が出なくても財務効果案を最低1件残す。freeNote に試算の式と対象製品・顧客・期間、不足データと確認先を短く書く。投資支出と営業費用は区別する。` : prompt;
  const firstText = await callModel(generationPrompt);
  const firstMs = clock() - firstStart;
  let core = evaluateOutput(firstText, ctx0, normalizations, args.autoPilotWorkingDraft);

  const shapeFailure = core.issues.find(({ code }) => code === 'JSON_NOT_FOUND' || code === 'SCHEMA_INVALID');
  if (args.autoPilotWorkingDraft && !core.ok && shapeFailure) {
    if (clock() - startedAt + firstMs <= REPAIR_TIME_LIMIT_MS) {
      try {
        const retriedText = await callModel(`${generationPrompt}

直前の出力は計画書のJSONとして検証できなかった。同じ案件について最初から出力し直す。
JSONオブジェクトを1つだけ返し、例のキー・値の型・必須項目に従う。長い説明は短くし、途中で切らず閉じ括弧まで出力する。`);
        core = evaluateOutput(retriedText, ctx0, normalizations, args.autoPilotWorkingDraft);
        notes.push({
          severity: 'info', code: 'AUTOPILOT_SHAPE_RETRY', path: shapeFailure.path,
          message: core.ok ? '形式エラーの後、再生成した計画案の検証に通った' : '形式エラーの後の再生成も検証に通らなかった',
        });
      } catch {
        notes.push({
          severity: 'info', code: 'AUTOPILOT_SHAPE_RETRY_FAILED', path: shapeFailure.path,
          message: '形式エラーの後の再生成に失敗した',
        });
      }
    }
  } else if (!core.ok && hasReferenceError(core.issues)) {
    if (clock() - startedAt + firstMs > REPAIR_TIME_LIMIT_MS) {
      notes.push({ severity: 'info', code: 'REF_REPAIR_SKIPPED', path: 'sourceRefs', message: '残り時間が足りないため、参照IDの修正は行わなかった' });
    } else {
      const repairPrompt = buildReferenceRepairPrompt({
        original: firstText,
        issues: core.issues.filter((i) => i.severity === 'error'),
        sources: ctx0.sources,
      });
      let repairedText: string | null = null;
      try {
        repairedText = await callModel(repairPrompt);
      } catch (e) {
        console.error('[stage4-generate] reference repair call failed', e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200));
      }
      if (repairedText === null) {
        notes.push({ severity: 'info', code: 'REF_REPAIR_FAILED', path: 'sourceRefs', message: '参照IDの修正の呼び出しに失敗した' });
      } else {
        core = evaluateOutput(repairedText, ctx0, normalizations, args.autoPilotWorkingDraft);
        notes.push(
          core.ok
            ? { severity: 'info', code: 'REF_REPAIRED', path: 'sourceRefs', message: '入力にない参照IDを、AIに一度だけ修正させ、修正後の出力を検証した' }
            : { severity: 'info', code: 'REF_REPAIR_FAILED', path: 'sourceRefs', message: '参照IDの修正後も、検証で不合格になった' }
        );
      }
    }
  }

  const normalizationNotes: PlanIssue[] = normalizations.map((n) => ({
    severity: 'info' as const,
    code: 'SHAPE_NORMALIZED',
    path: `${n.path}.${n.key}`,
    message: `検証の前に、余分な項目 ${n.key} を取り除いた（内容は正規化の記録に残す）`,
  }));
  return { ...core, issues: [...core.issues, ...normalizationNotes, ...notes], normalizations, rawOutput };
}

/* モデルの応答を、JSONの取り出し・形の検証・参照IDの正規化・計画の組み立て・計画の検証にかける */
function evaluateOutput(text: string, ctx0: PlanContext, normalizations: Normalization[], autoPilotWorkingDraft = false): EngineCore {
  const fail = (issue: PlanIssue): EngineCore => ({
    ok: false,
    plan: null,
    estimates: [],
    issues: [issue],
    executionStartable: false,
    context: ctx0,
  });

  let json: unknown;
  try {
    json = extractJson(text);
  } catch (e) {
    return fail({ severity: 'error', code: 'JSON_NOT_FOUND', path: '$', message: e instanceof Error ? e.message : 'JSON解析失敗' });
  }
  const normalized = normalizeKnownDrift(json);
  json = normalized.json;
  normalizations.push(...normalized.applied);

  const parsed = PlanDraftSchema.safeParse(json);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const path = firstIssue?.path.map(String).join('.') ?? '$';
    const summary = safeTypeSummary(firstIssue ? valueAtPath(json, firstIssue.path) : json);
    console.error('[stage4-generate] schema-invalid-field', JSON.stringify({
      path,
      ...summary,
      reason: firstIssue?.code ?? 'unknown',
    }));
    return fail({
      severity: 'error',
      code: 'SCHEMA_INVALID',
      path,
      message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' / '),
    });
  }
  const known = new Set(ctx0.sources.map((x) => x.ref));
  const canon = canonicalizeRefs(parsed.data, known);
  const draft = canon.value;

  const issues: PlanIssue[] = [];
  if (canon.normalized > 0) {
    issues.push({
      severity: 'info',
      code: 'REF_NORMALIZED',
      path: 'sourceRefs',
      message: `角括弧付きの参照ID ${canon.normalized} 件を、既知の正規IDに直した（例：${canon.samples.join('、')}）`,
    });
  }
  let ctx: PlanContext & { endYm: string; periodBasis: NonNullable<PlanContext['periodBasis']> };
  if (ctx0.endYm !== null && ctx0.periodBasis !== null) {
    if (draft.provisionalPeriod) {
      issues.push({
        severity: 'warning',
        code: 'PERIOD_PROPOSAL_IGNORED',
        path: 'provisionalPeriod',
        message: '入力に期間の根拠があるため、AIの仮期間は使わなかった',
      });
    }
    ctx = { ...ctx0, endYm: ctx0.endYm, periodBasis: ctx0.periodBasis };
  } else {
    if (!draft.provisionalPeriod) {
      return fail({
        severity: 'error',
        code: 'PERIOD_PROPOSAL_MISSING',
        path: 'provisionalPeriod',
        message: '入力に期間の根拠が無いのに、AIが仮期間を提案していない',
      });
    }
    ctx = { ...ctx0, endYm: draft.provisionalPeriod.endYm, periodBasis: 'AI_PROVISIONAL' };
  }

  if (autoPilotWorkingDraft) {
    draft.section4.financeItems = autoPilotFinanceItems(draft.section4.financeItems, ctx);
  }
  const assembled = assemblePlan(draft, ctx);
  const plan = autoPilotWorkingDraft ? alignWorkingKpiDueDates(assembled, issues) : assembled;
  issues.push(...validatePlan(plan, ctx));

  return {
    ok: !issues.some((i) => i.severity === 'error'),
    plan,
    estimates: draft.section4.financeItems.map(estimateFinanceItem),
    issues,
    executionStartable: draft.section5.responsible.name !== null,
    context: ctx,
  };
}

import type {
  FinanceEffect,
  FinanceEffectKind,
  FinanceEffectMethod,
  FinanceEffectQuestionAnswers,
  FinanceEffectSource,
  SpendAmountBasis,
} from '@/types/strategy';

export const FINANCE_EFFECT_KINDS: FinanceEffectKind[] = ['REVENUE_UP', 'COST_REDUCTION', 'COST_INCREASE', 'NOT_FINANCIAL'];
export const FINANCE_EFFECT_METHODS: FinanceEffectMethod[] = ['QUANTITY_UNIT_PRICE', 'FUNNEL', 'DIRECT_AMOUNT'];
const AMOUNT_BASES: SpendAmountBasis[] = ['TOTAL', 'MONTHLY', 'ANNUAL'];
const SOURCES: FinanceEffectSource[] = ['AI_PROPOSED', 'USER_INPUT'];

const ANSWER_VALUES: Record<keyof FinanceEffectQuestionAnswers, string[]> = {
  validity: ['OK', 'EDITED', 'UNKNOWN'],
  meaning: ['YES', 'NO', 'UNKNOWN'],
  timing: ['SET', 'UNKNOWN'],
  operatingIncome: ['SET', 'UNKNOWN'],
};

function readQuestionAnswers(raw: unknown): FinanceEffectQuestionAnswers | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of Object.keys(ANSWER_VALUES) as (keyof FinanceEffectQuestionAnswers)[]) {
    if (typeof r[key] === 'string' && ANSWER_VALUES[key].includes(r[key] as string)) out[key] = r[key] as string;
  }
  return Object.keys(out).length > 0 ? (out as FinanceEffectQuestionAnswers) : undefined;
}

export const FINANCE_EFFECT_KIND_LABEL: Record<FinanceEffectKind, string> = {
  REVENUE_UP: '売上増加',
  COST_REDUCTION: '原価削減',
  COST_INCREASE: '追加費用',
  NOT_FINANCIAL: '財務換算しない',
};

export const FINANCE_EFFECT_METHOD_LABEL: Record<FinanceEffectMethod, string> = {
  QUANTITY_UNIT_PRICE: '数量×単価',
  FUNNEL: '商談数×受注率×平均受注額',
  DIRECT_AMOUNT: '直接金額',
};

export const FINANCE_EFFECT_BASIS_LABEL: Record<SpendAmountBasis, string> = {
  TOTAL: '一回限り（総額）',
  MONTHLY: '月額',
  ANNUAL: '年額',
};

export type FinanceEffectStatus = 'NOT_SET' | 'NOT_FINANCIAL' | 'INCOMPLETE' | 'DRAFT' | 'CONFIRMED';

export type FinanceEffectResult = {
  status: FinanceEffectStatus;
  missing: string[];
  /** 入力された期間あたりの金額（円）。一回限りなら総額、月額なら1か月、年額なら1年 */
  amountYen?: number;
  totalYen?: number;
  monthlyYen?: number;
  annualYen?: number;
  /** 一回限りの効果（符号つき。売上増は含めない） */
  oneTimeOperatingEffectYen?: number;
  /** 年額の営業利益への効果（符号つき。売上増は含めない） */
  annualOperatingEffectYen?: number;
  /** 売上増加の年額（売上増加の施策のみ） */
  annualRevenueYen?: number;
  /** 売上増加で原価率が入力された場合の参考原価（年額）。営業利益の算定には使わない */
  referenceCostYen?: number;
  /** 売上増加の粗利益（年額。原価率が入力されたときだけ）。営業利益には、追加販売管理費等を引いたものだけを使う */
  annualGrossProfitYen?: number;
  totalGrossProfitYen?: number;
  formula?: string;
};

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;

function isYm(v: unknown): v is string {
  return typeof v === 'string' && YM.test(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function nonEmpty(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function yen(v: number): string {
  return `${Math.round(v).toLocaleString('ja-JP')}円`;
}

/** 財務効果の算定。入力が不足・不正なら未算定（missing に理由を入れ、金額は返さない） */
export function computeFinanceEffect(
  effect: FinanceEffect | null | undefined,
  options: { projectHasCostIncrease?: boolean } = {}
): FinanceEffectResult {
  if (!effect || !FINANCE_EFFECT_KINDS.includes(effect.kind)) {
    return { status: 'NOT_SET', missing: [] };
  }
  if (effect.kind === 'NOT_FINANCIAL') {
    return { status: 'NOT_FINANCIAL', missing: [] };
  }

  const missing: string[] = [];
  const { method, amountBasis } = effect;

  if (!method || !FINANCE_EFFECT_METHODS.includes(method)) missing.push('算定方法');
  if (!amountBasis || !AMOUNT_BASES.includes(amountBasis)) missing.push('金額の単位（一回限り・月額・年額）');
  if (!isYm(effect.startYm)) missing.push('効果の開始時期');
  if (effect.endYm !== undefined && (!isYm(effect.endYm) || (isYm(effect.startYm) && effect.endYm < effect.startYm))) {
    missing.push('効果の終了時期（開始より後の月）');
  }
  if (!nonEmpty(effect.sourceNote)) missing.push('算定根拠・出所');
  if (effect.costRatePct !== undefined && (!isFiniteNumber(effect.costRatePct) || effect.costRatePct < 0 || effect.costRatePct > 100)) {
    missing.push('原価率（0〜100%）');
  }

  let perPeriod: number | undefined;
  let formula: string | undefined;

  if (method === 'QUANTITY_UNIT_PRICE') {
    const okQty = isFiniteNumber(effect.quantity) && effect.quantity > 0;
    const okPrice = isFiniteNumber(effect.unitPriceYen) && effect.unitPriceYen >= 0;
    if (!okQty) missing.push('数量');
    if (!okPrice) missing.push('単価');
    if (okQty && okPrice) {
      perPeriod = effect.quantity! * effect.unitPriceYen!;
      formula = `${effect.quantity}（数量）× ${yen(effect.unitPriceYen!)}（単価）`;
    }
  } else if (method === 'FUNNEL') {
    if (effect.kind !== 'REVENUE_UP') missing.push('商談数×受注率×平均受注額は売上増加の施策にのみ使えます');
    const okMeetings = isFiniteNumber(effect.meetingsPerPeriod) && effect.meetingsPerPeriod >= 0;
    const okRate = isFiniteNumber(effect.winRatePct) && effect.winRatePct >= 0 && effect.winRatePct <= 100;
    const okDeal = isFiniteNumber(effect.averageDealYen) && effect.averageDealYen >= 0;
    if (!okMeetings) missing.push('商談数');
    if (!okRate) missing.push('受注率（0〜100%）');
    if (!okDeal) missing.push('平均受注額');
    if (okMeetings && okRate && okDeal && effect.kind === 'REVENUE_UP') {
      perPeriod = effect.meetingsPerPeriod! * (effect.winRatePct! / 100) * effect.averageDealYen!;
      formula = `${effect.meetingsPerPeriod}件 × ${effect.winRatePct}% × ${yen(effect.averageDealYen!)}`;
    }
  } else if (method === 'DIRECT_AMOUNT') {
    if (!isFiniteNumber(effect.directAmountYen) || effect.directAmountYen < 0) missing.push('直接金額');
    else {
      perPeriod = effect.directAmountYen;
      formula = `直接入力：${yen(effect.directAmountYen)}`;
    }
  }

  if (missing.length > 0 || perPeriod === undefined || !amountBasis) {
    return { status: 'INCOMPLETE', missing };
  }

  const sign = effect.kind === 'COST_INCREASE' ? -1 : 1;
  const result: FinanceEffectResult = {
    status: effect.confirmed === true ? 'CONFIRMED' : 'DRAFT',
    missing: [],
    amountYen: perPeriod,
    formula: `${formula}（${FINANCE_EFFECT_BASIS_LABEL[amountBasis]}）`,
  };
  const operatingPerPeriod = operatingPerPeriodOf(effect, sign * perPeriod, options.projectHasCostIncrease === true);

  if (amountBasis === 'TOTAL') {
    result.totalYen = perPeriod;
    if (effect.kind === 'REVENUE_UP' && effect.costRatePct !== undefined) {
      result.totalGrossProfitYen = perPeriod * (1 - effect.costRatePct / 100);
    }
    if (operatingPerPeriod !== undefined) result.oneTimeOperatingEffectYen = operatingPerPeriod;
    return result;
  }

  const annual = amountBasis === 'MONTHLY' ? perPeriod * 12 : perPeriod;
  result.monthlyYen = amountBasis === 'MONTHLY' ? perPeriod : perPeriod / 12;
  result.annualYen = annual;
  const annualOperating =
    operatingPerPeriod === undefined ? undefined : amountBasis === 'MONTHLY' ? operatingPerPeriod * 12 : operatingPerPeriod;

  if (effect.kind === 'REVENUE_UP') {
    result.annualRevenueYen = annual;
    if (effect.costRatePct !== undefined && isFiniteNumber(effect.costRatePct)) {
      result.referenceCostYen = annual * (effect.costRatePct / 100);
      result.annualGrossProfitYen = annual - result.referenceCostYen;
    }
    if (annualOperating !== undefined) result.annualOperatingEffectYen = annualOperating;
  } else {
    result.annualOperatingEffectYen = annualOperating;
  }
  return result;
}

/** 施策に紐づく財務効果（1件または複数件）。保存形式の差を吸収する。 */
export function financeEffectsOf(project: object): FinanceEffect[] {
  const p = project as { financeEffect?: FinanceEffect; financeEffects?: FinanceEffect[] };
  return [p.financeEffect, ...(Array.isArray(p.financeEffects) ? p.financeEffects : [])].filter(
    (e): e is FinanceEffect => !!e && typeof e === 'object',
  );
}

/** 確認済み（STAGE6に反映される）の追加費用（COST_INCREASE）を持つか */
export function hasConfirmedAddCost(effects: readonly FinanceEffect[]): boolean {
  return effects.some((e) => e.kind === 'COST_INCREASE' && computeFinanceEffect(e).status === 'CONFIRMED');
}

/** 施策が確認済みの追加費用を持つか（STAGE6の営業利益の差し引きの判定に渡す） */
export function addCostConfirmedOf(project: object): boolean {
  return hasConfirmedAddCost(financeEffectsOf(project));
}

/* 追加販売管理費等を、粗利益から差し引くか。同じ案件の追加費用（別の効果）と同じ費用なら、その効果で一度だけ差し引く。
 * 同じかどうか未回答で、同じ案件に追加費用があれば、二重に差し引くおそれがあるため判定しない（未算定）。 */
export function revenueSgaRuleOf(effect: FinanceEffect, projectHasCostIncrease: boolean): 'NONE' | 'DEDUCT' | 'UNKNOWN' {
  if (effect.sgaSameAsAddCost === true) return projectHasCostIncrease ? 'NONE' : 'UNKNOWN';
  if (effect.sgaCostYen === 0) return 'NONE';
  if (effect.sgaSameAsAddCost === false) return 'DEDUCT';
  return projectHasCostIncrease ? 'UNKNOWN' : 'DEDUCT';
}

/** 売上増加の営業利益増分（期間あたり）。直接入力の増分があればそれを使い、無ければ粗利益から追加販売管理費等を引く。どちらも無ければ未算定（0とはみなさない） */
export function revenueOperatingPerPeriodOf(
  effect: FinanceEffect,
  revenuePerPeriod: number,
  projectHasCostIncrease = false
): number | undefined {
  if (isFiniteNumber(effect.operatingIncomeEffectYen)) return effect.operatingIncomeEffectYen;
  if (!isFiniteNumber(effect.costRatePct)) return undefined;
  const gross = revenuePerPeriod * (1 - effect.costRatePct / 100);
  const rule = revenueSgaRuleOf(effect, projectHasCostIncrease);
  if (rule === 'NONE') return gross;
  if (rule === 'DEDUCT' && isFiniteNumber(effect.sgaCostYen) && effect.sgaCostYen >= 0) return gross - effect.sgaCostYen;
  return undefined;
}

/** 営業利益への効果（期間あたり・符号つき） */
function operatingPerPeriodOf(effect: FinanceEffect, costEffectPerPeriod: number, projectHasCostIncrease: boolean): number | undefined {
  if (effect.kind === 'COST_INCREASE' && effect.costIncludedInGrossProfit === true) return 0;
  if (effect.kind !== 'REVENUE_UP') return costEffectPerPeriod;
  return revenueOperatingPerPeriodOf(effect, costEffectPerPeriod, projectHasCostIncrease);
}

export type FinanceEffectOverlap = {
  deptName: string;
  projectTitle: string;
  /** 計上を保留する根拠がある。false は注意の表示だけで、計上は止めない */
  holding: boolean;
  reason: string;
};

type OverlapEntry = { d: number; p: number; deptName: string; projectTitle: string; rawTitle: string; effects: FinanceEffect[] };

const recordOf = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function overlapEntriesOf(departments: unknown): OverlapEntry[] {
  const out: OverlapEntry[] = [];
  listOf(departments).forEach((deptRaw, d) => {
    const dept = recordOf(deptRaw);
    const deptName = String(dept.name ?? '').trim() || '部門未設定';
    listOf(dept.projects).forEach((projRaw, p) => {
      const proj = recordOf(projRaw);
      const rawTitle = String(proj.title ?? proj.name ?? '').trim();
      const effects = [proj.financeEffect, ...listOf(proj.financeEffects)]
        .map(normalizeFinanceEffect)
        .filter((e): e is FinanceEffect => e !== undefined);
      out.push({ d, p, deptName, projectTitle: rawTitle || '施策未設定', rawTitle, effects });
    });
  });
  return out;
}

/**
 * 保存しようとしている効果（self）と、同じ種類で期間が重なる他施策の効果を比べる。
 * 計上を保留するのは、対象範囲が同じ、または同じ部門・同じ施策名で内容も同じ（二重登録の疑い）場合だけ。
 * 同じ算定方法で期間が重なるだけの施策は、注意の表示にとどめる。
 */
export function findFinanceEffectOverlaps(departments: unknown, deptIdx: number, projIdx: number, self: FinanceEffect): FinanceEffectOverlap[] {
  if (!isFinancialKind(self.kind) || !isYm(self.startYm)) return [];
  const entries = overlapEntriesOf(departments);
  const here = entries.find((e) => e.d === deptIdx && e.p === projIdx);
  const selfScope = nonEmpty(self.scopeNote) ? self.scopeNote.trim() : null;
  const out: FinanceEffectOverlap[] = [];
  for (const e of entries) {
    if (e === here) continue;
    for (const o of e.effects) {
      if (o.kind !== self.kind || !isYm(o.startYm) || !periodsOverlap(self, o)) continue;
      const place = { deptName: e.deptName, projectTitle: e.projectTitle };
      if (selfScope !== null && nonEmpty(o.scopeNote) && o.scopeNote.trim() === selfScope) {
        out.push({ ...place, holding: true, reason: `対象範囲が同じです（${selfScope}）` });
      } else if (here && here.rawTitle !== '' && e.d === here.d && e.rawTitle === here.rawTitle && !isFinanceEffectMaterialChange(o, self)) {
        out.push({ ...place, holding: true, reason: '同じ部門に同じ施策名で、内容が同じ効果が登録されています' });
      } else if (o.method !== undefined && o.method === self.method) {
        out.push({ ...place, holding: false, reason: '同じ算定方法で期間が重なります（対象範囲は別、または未入力）' });
      }
    }
  }
  return out;
}

/** 保存済みの効果を基準にした候補の施策名（表示用）。保存前の判定には findFinanceEffectOverlaps を使う */
export function findFinanceEffectOverlapCandidates(departments: unknown, deptIdx: number, projIdx: number): string[] {
  const proj = recordOf(listOf(recordOf(listOf(departments)[deptIdx]).projects)[projIdx]);
  const self = normalizeFinanceEffect(proj.financeEffect);
  if (!self) return [];
  return findFinanceEffectOverlaps(departments, deptIdx, projIdx, self).map((o) => `${o.deptName} / ${o.projectTitle}`);
}

function isFinancialKind(kind: FinanceEffectKind): boolean {
  return kind === 'REVENUE_UP' || kind === 'COST_REDUCTION' || kind === 'COST_INCREASE';
}

function periodsOverlap(a: FinanceEffect, b: FinanceEffect): boolean {
  const aEnd = isYm(a.endYm) ? a.endYm : '9999-12';
  const bEnd = isYm(b.endYm) ? b.endYm : '9999-12';
  return (a.startYm as string) <= bEnd && (b.startYm as string) <= aEnd;
}

/** 保存済みデータを読むときの防御。不正な項目は捨て、読めない場合は undefined（未設定扱い） */
export function normalizeFinanceEffect(raw: unknown): FinanceEffect | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (!FINANCE_EFFECT_KINDS.includes(r.kind as FinanceEffectKind)) return undefined;

  const out: FinanceEffect = {
    kind: r.kind as FinanceEffectKind,
    source: SOURCES.includes(r.source as FinanceEffectSource) ? (r.source as FinanceEffectSource) : 'USER_INPUT',
    confirmed: r.confirmed === true,
  };
  if (FINANCE_EFFECT_METHODS.includes(r.method as FinanceEffectMethod)) out.method = r.method as FinanceEffectMethod;
  if (AMOUNT_BASES.includes(r.amountBasis as SpendAmountBasis)) out.amountBasis = r.amountBasis as SpendAmountBasis;
  if (isYm(r.startYm)) out.startYm = r.startYm;
  if (isYm(r.endYm)) out.endYm = r.endYm;

  const numericKeys = [
    'quantity',
    'unitPriceYen',
    'meetingsPerPeriod',
    'winRatePct',
    'averageDealYen',
    'directAmountYen',
    'costRatePct',
    'operatingIncomeEffectYen',
    'reductionBaseYen',
    'reductionRatePct',
    'sgaCostYen',
    'serviceCustomers',
    'servicePerCustomerCount',
  ] as const;
  for (const key of numericKeys) {
    if (isFiniteNumber(r[key])) out[key] = r[key] as number;
  }

  for (const key of ['scopeNote', 'sourceNote', 'overlapNote', 'confirmedAt'] as const) {
    if (typeof r[key] === 'string') out[key] = r[key] as string;
  }
  for (const key of ['isIncremental', 'meetingBasisConfirmed', 'opIncomeIncludesAddCost', 'reductionConfirmed', 'sgaSameAsAddCost', 'costIncludedInGrossProfit'] as const) {
    if (typeof r[key] === 'boolean') out[key] = r[key] as boolean;
  }
  if (r.revenueKind === 'PAID_DEVELOPMENT' || r.revenueKind === 'MASS_PRODUCTION' || r.revenueKind === 'SERVICE') {
    out.revenueKind = r.revenueKind;
  }
  const answers = readQuestionAnswers(r.questionAnswers);
  if (answers) out.questionAnswers = answers;
  return out;
}

/** 施策の追加の効果（2つ目以降）を読む。読めない項目は捨てる */
export function normalizeFinanceEffects(raw: unknown): FinanceEffect[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((e) => normalizeFinanceEffect(e)).filter((e): e is FinanceEffect => e !== undefined);
}

export type FinanceEffectViewModel = {
  statusLabel: string;
  tone: 'muted' | 'warning' | 'info' | 'success';
  missingText: string | null;
  notice: string;
};

/** 画面の表示文言（状態と不足項目）。STAGE6へは反映されないことを必ず添える */
const MISSING_FIELD_HINT: Record<string, string> = {
  '算定方法': '「算定方法」',
  '金額の単位（一回限り・月額・年額）': '「金額の単位」',
  '効果の開始時期': '「効果の開始月」',
  '効果の終了時期（開始より後の月）': '「終了月」',
  '算定根拠・出所': '「算定根拠・出所」',
  '原価率（0〜100%）': '「原価率」',
  '数量': '「数量」',
  '単価': '「単価（百万円）」',
  '商談数': '「商談数」',
  '受注率（0〜100%）': '「受注率（%）」',
  '平均受注額': '「平均受注額（百万円）」',
  '直接金額': '「金額（百万円）」',
};

function missingTextOf(missing: string[]): string {
  return `不足：${missing.map((m) => (MISSING_FIELD_HINT[m] ? `${m}（${MISSING_FIELD_HINT[m]}に入力）` : m)).join('、')}`;
}

export function financeEffectViewModel(effect: FinanceEffect | undefined): FinanceEffectViewModel {
  const result = computeFinanceEffect(effect);
  const notice = '利用者が確認済みにした算定根拠だけが、STAGE6の条件付きPL・CF試算に反映されます。経営目標・旧北極星の金額には加算しません。未確認の内容は反映されません。';
  switch (result.status) {
    case 'NOT_SET':
      return { statusLabel: '未設定（任意）', tone: 'muted', missingText: null, notice };
    case 'NOT_FINANCIAL':
      return { statusLabel: '財務換算しない施策', tone: 'muted', missingText: null, notice };
    case 'INCOMPLETE':
      return {
        statusLabel: '未算定（入力不足）',
        tone: 'warning',
        missingText: result.missing.length ? missingTextOf(result.missing) : null,
        notice,
      };
    case 'DRAFT':
      return { statusLabel: '未確定（確認待ち）', tone: 'info', missingText: null, notice };
    case 'CONFIRMED':
      return { statusLabel: '利用者が確認済み', tone: 'success', missingText: null, notice };
  }
}

/** 確認内容そのもの。ここが変わると確認は無効になる（overlapNote は表示上の注記なので含めない） */
const CONFIRMATION_MATERIAL_KEYS = [
  'kind',
  'method',
  'amountBasis',
  'startYm',
  'endYm',
  'quantity',
  'unitPriceYen',
  'meetingsPerPeriod',
  'winRatePct',
  'averageDealYen',
  'directAmountYen',
  'costRatePct',
  'operatingIncomeEffectYen',
  'isIncremental',
  'meetingBasisConfirmed',
  'opIncomeIncludesAddCost',
  'sgaSameAsAddCost',
  'costIncludedInGrossProfit',
  'revenueKind',
  'reductionConfirmed',
  'reductionBaseYen',
  'reductionRatePct',
  'sgaCostYen',
  'serviceCustomers',
  'servicePerCustomerCount',
  'scopeNote',
  'sourceNote',
  'source',
] as const;

export function isFinanceEffectMaterialChange(prev: FinanceEffect | undefined, next: FinanceEffect | undefined): boolean {
  if (!prev || !next) return prev !== next;
  return CONFIRMATION_MATERIAL_KEYS.some((k) => prev[k] !== next[k]);
}

/** 保存前に確認状態を整える。確認内容が変わった・新規なら未確認。同じ内容の確認は、元の確認日時を保つ */
export function guardFinanceEffectConfirmation(prev: unknown, nextRaw: unknown): FinanceEffect | undefined {
  const next = normalizeFinanceEffect(nextRaw);
  if (!next) return undefined;
  const before = normalizeFinanceEffect(prev);
  const sameContent = before !== undefined && !isFinanceEffectMaterialChange(before, next);

  if (!next.confirmed || !sameContent) {
    const out: FinanceEffect = { ...next, confirmed: false };
    delete out.confirmedAt;
    return out;
  }
  const confirmedAt = before.confirmed ? before.confirmedAt : next.confirmedAt;
  const out: FinanceEffect = { ...next, confirmed: true };
  if (confirmedAt) out.confirmedAt = confirmedAt;
  else delete out.confirmedAt;
  return out;
}

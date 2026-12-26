import { STRATEGY, FUTURE, MIDTERM } from '@/lib/stage2/strategyPrinciples';
import { assessReview, REVIEW } from '@/lib/stage2/strategyReview';
import { runDocumentChecks } from '@/lib/stage2/documentChecks';
/* eslint-disable @typescript-eslint/no-explicit-any */
import { isStage2AiProposal, omitDraftRevenueShare, splitStage2Answers } from '@/lib/stage2/inputProvenance';
import { buildStrategyProfitScenarios, missingProfitScenarioProse } from '@/lib/stage2/strategyProfitScenarios';
import { portfolioForStrategy } from '@/lib/stage1/businessPortfolio';
import { hasSubstantiveChapterOne } from '@/lib/stage2/finalStoryDraft';
import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

import { NextRequest, NextResponse } from 'next/server';
import { openai } from '@/lib/openai';
import { getIndustryLabel as _getIndustryLabel } from '@/utils/industryTemplates';
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership, assertMinRole } from '@/lib/server/rbacGuard';
import { canRunAutoPilot } from '@/lib/autopilot/permission';
import {
  FINANCE_OPERATING_PROFIT_COLUMN_BASES,
  FINANCE_SALES_COLUMN_BASES,
  findMoneyColumns,
  selectMoneyInMillion,
} from '@/utils/finance/financeColumnUnit';
import { logAuditEvent, extractAuditMetadata } from '@/lib/server/auditLog';
import { getStage2QuestionById } from '@/lib/stage2/questions12';
import { swotBullets } from '@/lib/stage2/swotPrompt';
import { issueEditMatchesLatest } from '@/lib/stage2/issueAnalysis';
import { logInputGuard, checkSuspiciousKeywords } from '@/lib/inputGuardLogger';
import { isValidFinalStoryDraft } from '@/lib/stage2/finalStoryDraft';

/* =========================
 * モデル設定
 * =======================*/
import { AI_MODELS, getOpenAIModelParamsForProcess, getTokenLimitParam, MODEL_CONFIGURATIONS } from '@/lib/modelConfig';



/* =========================
 * 勝ちパターン10選（④連携）
 * =======================*/
type WinningPatternKey =
  | 'priceLeader'
  | 'categoryKing'
  | 'nicheDomination'
  | 'platformPlay'
  | 'subscriptionMoat'
  | 'manufacturingKaizen'
  | 'serviceDelight'
  | 'dataNetwork'
  | 'brandTrust'
  | 'speedOperator';

/* =========================
 * 見出し（固定）
 * =======================*/
const SIMPLE_HEADS = ['なぜ今', 'どう戦う', 'どんな未来', 'どう実行する'] as const;
const MIDTERM_RESERVE_MS = 16_000;
const RESPONSE_MARGIN_MS = 2_000;
const TITLE_TEMPLATES = [
  '第1章：なぜ今',
  '第2章：どう戦う',
  '第3章：どんな未来',
  '第4章：どう実行に落とすか（部門戦略・KPI・実行管理）',
] as const;

/* =========================
 * Utils（必要最小限）
 * =======================*/
function sanitize(text: unknown, max = 4000): string {
  const s = text == null ? '' : typeof text === 'string' ? text : String(text);
  return s.replace(/\u0000/g, '').replace(/\s+$/g, '').slice(0, max);
}
function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function asText(v: unknown, max = 4000): string {
  return sanitize(v, max).trim();
}
function asArray<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}
function pickFirstText(...values: unknown[]): string {
  for (const v of values) {
    const t = asText(v);
    if (t) return t;
  }
  return '';
}
function normalizeNewlines(s = ''): string {
  return s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}
function safeSerialize(v: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    return String(v);
  }
}
function safeGetIndustryLabel(code: string, opts?: { full?: boolean }): string {
  try {
      if (typeof _getIndustryLabel === 'function') return _getIndustryLabel(code, opts);
  } catch {}
  return code || '—';
}
function extractJsonLoose<T = any>(raw: string): T | null {
  if (!raw) return null;
  const tryParse = (s: string) => {
    try {
      return JSON.parse(s) as T;
    } catch {
      return null;
    }
  };
  const direct = tryParse(raw);
  if (direct && (typeof direct === 'object' || Array.isArray(direct))) return direct;
  const fence = raw.match(/```json\s*([\s\S]*?)```/i);
  if (fence?.[1]) {
    const j = tryParse(fence[1]);
    if (j) return j;
  }
  const obj = raw.match(/\{[\s\S]*\}/);
  if (obj?.[0]) {
    const j = tryParse(obj[0]);
    if (j) return j;
  }
  const arr = raw.match(/\[[\s\S]*\]/);
  if (arr?.[0]) {
    const j = tryParse(arr[0]);
    if (j) return j;
  }
  return null;
}

/** 日本語テキストの余計な半角スペースを整理 */
function tidyJa(s: string): string {
  if (!s) return s;
  let out = s;
  // 漢字・ひらがな・カタカナ間の半角スペースを除去
  out = out.replace(
    /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[ ]+([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu,
    '$1$2',
  );
  // 記号前後の余計なスペース
  out = out.replace(/([、。％%！!？?」』）)＞>])[ ]+/gu, '$1');
  out = out.replace(/[ ]+([、。％%！!？?」』）)＞>])/gu, '$1');
  // 数字と％を詰める
  out = out.replace(/(\d)[ ]+％/g, '$1％');
  // 連続スペース縮約
  out = out.replace(/[ ]{2,}/g, ' ');
  return out;
}

/* =========================
 * 財務ミニ要約（スリム版）
 * =======================*/
type FinanceRow = Record<string, unknown>;
type Trend = 'up' | 'flat' | 'down' | null;

function tryParseJsonLocal<T = any>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function coerceFinanceArray(src: unknown): FinanceRow[] | undefined {
  if (Array.isArray(src)) return src as FinanceRow[];
  if (typeof src !== 'string') return undefined;
  const j = tryParseJsonLocal(src);
  if (Array.isArray(j)) return j as FinanceRow[];
  const lines = src.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return undefined;
  const headers = lines[0].split(',').map((h) => h.trim()).filter(Boolean);
  if (!headers.length) return undefined;
  const rows = lines.slice(1).map((ln) => {
    const cols = ln.split(',');
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = (cols[i] ?? '').trim();
    });
    return obj as FinanceRow;
  });
  return rows;
}
function toNum(v: unknown): number | null {
  if (v == null) return null;
  const s = String(v).replace(/[,\s％%]/g, '');
  if (!s || s.toLowerCase() === 'nan' || s.toLowerCase() === 'null') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function normKey(k: string): string {
  return k.toLowerCase().replace(/\s+|[_\-（）()]/g, '');
}
function pickField(row: FinanceRow, keys: string[]): number | null {
  const map = new Map<string, string>();
  for (const kk of Object.keys(row)) map.set(normKey(kk), kk);
  for (const k of keys) {
    const found = map.get(normKey(k));
    if (found) {
      const n = toNum((row as any)[found]);
      if (n != null) return n;
    }
  }
  for (const k of keys) {
    const nk = normKey(k);
    const maybe = [...map.keys()].find((kk) => kk.startsWith(nk));
    if (maybe) {
      const orig = map.get(maybe)!;
      const n = toNum((row as any)[orig]);
      if (n != null) return n;
    }
  }
  return null;
}
function getYear(row: FinanceRow): number | null {
  const keys = ['year', '年度', '決算年度', '会計年度', 'fiscalyear', '期'];
  for (const k of keys) {
    const m = Object.keys(row).find((kk) => normKey(kk) === normKey(k));
    if (m) {
      const val = (row as any)[m];
      const y = String(val).match(/(20\d{2}|19\d{2})/);
      if (y) return Number(y[1]);
      const n = toNum(val);
      if (n != null) return n;
    }
  }
  for (const v of Object.values(row))
    if (typeof v === 'string') {
      const y = v.match(/(20\d{2}|19\d{2})/);
      if (y) return Number(y[1]);
    }
  return null;
}
type FinanceSummary = {
  rowsUsed: number;
  latestYear?: number;
  latestSales?: number;
  latestOpProfit?: number;
  latestOpMargin?: number | null;
  revCagrPct?: number | null;
  trend?: Trend;
};
function buildFinanceSummary(csvFinanceData: unknown): FinanceSummary | null {
  const arr =
    coerceFinanceArray(csvFinanceData) ??
    (Array.isArray(csvFinanceData) ? (csvFinanceData as FinanceRow[]) : undefined);
  if (!Array.isArray(arr) || arr.length === 0) return null;

  const normalized = arr
    .map((r) => {
      const year = getYear(r);
      const sales = selectMoneyInMillion(findMoneyColumns(r, FINANCE_SALES_COLUMN_BASES))?.valueMillion ?? null;
      const opProfit = selectMoneyInMillion(findMoneyColumns(r, FINANCE_OPERATING_PROFIT_COLUMN_BASES))?.valueMillion ?? null;
      let opMargin = pickField(r, ['operatingmargin', '営業利益率']);
      if (opMargin == null && opProfit != null && sales != null && sales !== 0) {
        opMargin = (opProfit / sales) * 100;
      }
      return { year, sales, opProfit, opMargin };
    })
    .filter((x) => x.year != null || x.sales != null);

  if (normalized.length === 0) return null;

  normalized.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  const latest = normalized[0];

  const revPoints = normalized
    .filter((r) => r.year != null && r.sales != null)
    .slice()
    .sort((a, b) => (a.year as number) - (b.year as number));

  let revCagrPct: number | null = null;
  if (revPoints.length >= 2) {
    const first = revPoints[0];
    const last = revPoints[revPoints.length - 1];
    const years = (last.year! - first.year!) || 1;
    if ((first.sales! as number) > 0 && years > 0) {
      const cagr = Math.pow((last.sales! as number) / (first.sales! as number), 1 / years) - 1;
      revCagrPct = cagr * 100;
    }
  }

  let trend: Trend = null;
  if (revPoints.length >= 2) {
    const diffs = revPoints
      .slice(1)
      .map((p, i) => (p.sales! as number) - (revPoints[i].sales! as number));
    const up = diffs.every((d) => d >= 0);
    const down = diffs.every((d) => d <= 0);
    trend = up ? 'up' : down ? 'down' : 'flat';
  }

  return {
    rowsUsed: arr.length,
    latestYear: latest.year ?? undefined,
    latestSales: latest.sales ?? undefined,
    latestOpProfit: latest.opProfit ?? undefined,
    latestOpMargin: latest.opMargin ?? null,
    revCagrPct,
    trend,
  };
}

/* =========================
 * Q&A（12問：質問＋回答を引用）
 * =======================*/
type AnswerStep = { stepNumber: number; question: string; reason: string; answer: string };
type ChapterAnswers = { chapterIndex: number; chapterTitle: string; steps: AnswerStep[] };

function maxStepsForChapter(chapterIndex: number): number {
  switch (chapterIndex | 0) {
    case 0:
      return 2; // 第1章
    case 1:
      return 6; // 第2章
    case 2:
      return 2; // 第3章
    case 3:
      return 2; // 第4章
    default:
      return 2;
  }
}

/**
 * 12問（章別ステップ）を「質問＋回答」セットでプロンプトへ渡す。
 * - 章ごとの最大ステップ数（2/6/2/2）に合わせて抽出
 * - 12問回答は経営層の意思決定材料なので、要点が落ちないよう長めに保持
 * - 質問文が無い場合も耐える
 */
function buildAnswersRich(a2: ChapterAnswers[] = [], proposals = false): string {
  const blocks: string[] = [];
  const by = [...a2]
    .sort((a, b) => (a.chapterIndex ?? 0) - (b.chapterIndex ?? 0))
    .slice(0, 4);

  for (const chap of by) {
    const chapIdx = chap.chapterIndex ?? 0;
    const maxSteps = maxStepsForChapter(chapIdx);
    const steps = (chap.steps ?? []).slice(-maxSteps);

    const lines = steps
      .map((s) => {
        const q = sanitize(s.question, 140).trim();
        const a = sanitize((s.answer || s.reason || '').trim(), 1200).trim();
        if ((!q && !a) || isStage2AiProposal(a) !== proposals) return '';
        return `  - Q${s.stepNumber ?? ''}${q ? `: ${q}` : ''}\n    A: 「${a || '—'}」`;
      })
      .filter(Boolean);

    if (lines.length) {
      blocks.push(
        `- ${chap.chapterTitle || `第${chapIdx + 1}章`}（議論の要点/12問）:\n${lines.join('\n')}`,
      );
    }
  }

  return blocks.join('\n');
}

/** 12問回答から、業種を固定しない経営意思ダイジェストを抽出する。 */
function extractStrategicIntentDigest(answers12: unknown): Record<string, unknown> | null {
  const arr = asArray<Record<string, unknown>>(answers12);
  if (!arr.length) return null;

  const byId = new Map<string, Record<string, unknown>>();
  for (const a of arr) {
    const id = asText(a.id, 40);
    if (id) byId.set(id, a);
  }
  const answerOf = (id: string, max: number) => asText(byId.get(id)?.answer, max);
  const joinAnswers = (ids: string[], max: number) =>
    ids.map((id) => answerOf(id, max)).filter(Boolean).join('。');

  const digest: Record<string, unknown> = {};

  const crisis = joinAnswers(['ch0-q1', 'ch0-q2'], 300);
  if (crisis) digest.coreCrisis = sanitize(crisis, 500);

  const lostOpp = answerOf('ch0-q2', 500);
  if (lostOpp) digest.lostOpportunity = sanitize(lostOpp, 500);

  const futureIssues = answerOf('ch1-q1', 500);
  if (futureIssues) digest.futureCustomerIssues = sanitize(futureIssues, 500);

  const customerValue = answerOf('ch1-q2', 500);
  if (customerValue) digest.customerValue = sanitize(customerValue, 500);

  const strength = answerOf('ch1-q3', 500);
  if (strength) digest.strength = sanitize(strength, 500);

  const stopDoing = answerOf('ch1-q6', 300);
  if (stopDoing) digest.stopDoing = stopDoing.split(/[、。\n]+/).filter(Boolean).slice(0, 5);

  // 重点市場・重点顧客・重点領域は、固定キーワードで作らず、該当設問の回答本文を素材として渡す。
  const priorityMarketSource = [
    byId.get('ch1-q1')?.answer,
    byId.get('ch1-q2')?.answer,
    byId.get('ch2-q1')?.answer,
    byId.get('ch2-q2')?.answer,
  ]
    .filter(Boolean)
    .map((a) => asText(a, 350))
    .join('。');
  if (priorityMarketSource) digest.priorityMarketSource = sanitize(priorityMarketSource, 900);

  const resourceShift = joinAnswers(['ch1-q4', 'ch1-q6'], 300);
  if (resourceShift) digest.resourceShift = sanitize(resourceShift, 500);

  const kpiShift = joinAnswers(['ch2-q2', 'ch3-q1'], 300);
  if (kpiShift) digest.kpiShift = sanitize(kpiShift, 600);

  const firstActions = answerOf('ch3-q2', 500);
  if (firstActions) digest.firstActions = sanitize(firstActions, 600);

  return Object.keys(digest).length > 0 ? digest : null;
}

/* =========================
 * 事業ポートフォリオ正規化
 * =======================*/
type NormalizedBusiness = {
  name: string;
  revenueShare?: number;
  growth?: number;
  margin?: number;
  fiscalYear?: number;
};
type NormalizedPortfolio = {
  businesses?: NormalizedBusiness[];
  focus?: string;
};

function normalizePortfolioInput(
  portfolio: unknown,
  businessPortfolio: unknown,
): NormalizedPortfolio | null {
  // ① 旧形式 { businesses: [...], focus?: string } が来ている場合
  const p = portfolio as any;
  if (p && Array.isArray(p.businesses)) {
    const businesses: NormalizedBusiness[] = (p.businesses as any[]).map((b) => ({
      name:
        b?.name ??
        b?.businessName ??
        b?.segmentName ??
        b?.title ??
        '（名称未設定の事業）',
      revenueShare:
        typeof b?.revenueShare === 'number'
          ? b.revenueShare
          : typeof b?.salesShare === 'number'
          ? b.salesShare
          : typeof b?.share === 'number'
          ? b.share
          : undefined,
      growth:
        typeof b?.growthRate === 'number'
          ? b.growthRate
          : typeof b?.growth === 'number'
          ? b.growth
          : undefined,
      margin:
        typeof b?.profitMargin === 'number'
          ? b.profitMargin
          : typeof b?.margin === 'number'
          ? b.margin
          : undefined,
    }));
    return { businesses, focus: p?.focus };
  }

  // ② 新形式 businessPortfolio: BusinessPortfolioItem[] 想定
  const units = Array.isArray(businessPortfolio) ? businessPortfolio : asArray(asRecord(businessPortfolio).units);
  if (units.length) {
    const businesses: NormalizedBusiness[] = units.map((b: any) => ({
      fiscalYear: typeof b?.fiscalYear === 'number' ? b.fiscalYear : undefined,
      name:
        b?.name ??
        b?.businessName ??
        b?.segmentName ??
        b?.title ??
        '（名称未設定の事業）',
      revenueShare:
        typeof b?.revenueShare === 'number'
          ? b.revenueShare
          : typeof b?.salesShare === 'number'
          ? b.salesShare
          : typeof b?.share === 'number'
          ? b.share
          : undefined,
      growth:
        typeof b?.growthRate === 'number'
          ? b.growthRate
          : typeof b?.growth === 'number'
          ? b.growth
          : undefined,
      margin:
        typeof b?.profitMargin === 'number'
          ? b.profitMargin
          : typeof b?.margin === 'number'
          ? b.margin
          : undefined,
    }));
    return { businesses };
  }


  return null;
}

/**
 * 事業ごとの役割と全社の資源配分を整理するためのガイド。
 * 特定企業の固定ロジックにはせず、入力されたセグメント名・事業名から役割を推定する。
 */
function buildPortfolioIntegrationGuide(args: {
  portfolio?: NormalizedPortfolio | null;
  segmentsText?: string;
  businessSegments?: unknown;
  mustKeepTerms?: string[];
}): string {
  const portfolioNames = (args.portfolio?.businesses || [])
    .map((b) => asText(b.name, 80))
    .filter(Boolean);
  const segmentNamesFromText = getUniqueSegmentNames(args.segmentsText);
  const segmentNamesFromObjects = asArray<Record<string, unknown>>(args.businessSegments)
    .map((x) => pickFirstText(x.name, x.title, x.segmentName, x.businessName))
    .filter(Boolean);
  const names = Array.from(new Set([...portfolioNames, ...segmentNamesFromText, ...segmentNamesFromObjects])).slice(0, 8);
  const joined = names.join('、');

  const importantTerms = (args.mustKeepTerms || []).slice(0, 5).join('、') || '入力された重点市場・用途・技術・顧客価値';

  if (!names.length) {
    return [
      '- 事業区分が分からない場合は、入力から読み取れる顧客、用途、強みを基に、全社の選択とその理由を示す。',
      '- 第2章では、顧客の課題と、それに応えられる自社の強みを結びつける。',
    ].join('\n');
  }

  const base = [
    `- 入力された事業・セグメント：${joined}`,
    '- 各事業の役割が全社の利益、資金、投資の優先順位にどうつながるかを書く。',
    '- 事業同士の技術・顧客・供給面で具体的な接点がある場合は、第2章で説明する。接点が確認できない事業は、収益基盤や資源配分上の役割を示す。',
    '- 事業数にかかわらず全事業を扱い、入力の根拠がある場合に限り他事業を支える役割も示す。',
    `- 重点市場・用途・技術・顧客価値は、${importantTerms} を中心に、入力にある語だけで具体化する。`,
  ];

  return base.join('\n');
}

/* =========================
 * STAGE2 入力素材フォーマット（互換対応）
 * =======================*/
function parseFiniteNumberLocal(v: unknown): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[,，\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function normalizeTargetYear(v: unknown): string {
  const s = asText(v, 80);
  if (!s) return '';
  const m = s.match(/(20\d{2}|19\d{2})/);
  return m ? `${m[1]}年度` : s;
}

function formatTargetValueForStory(valueRaw: unknown, unitRaw: unknown): string {
  const unit = asText(unitRaw, 40);
  const n = parseFiniteNumberLocal(valueRaw);
  const raw = asText(valueRaw, 80);
  if (n == null) return raw ? `${raw}${unit}` : '';

  // STAGE2の業績目標UIは「百万円」を標準単位にしている。
  // そのまま 90000百万円 と渡すと本文に 90000 と出やすいため、社員向けには億円へ正規化する。
  if (unit === '百万円' || unit.toLowerCase() === 'million yen') {
    const oku = n / 100;
    const okuText = Number.isInteger(oku) ? String(oku) : oku.toFixed(1).replace(/\.0$/, '');
    return `${okuText}億円（${n.toLocaleString('ja-JP')}百万円）`;
  }
  if (unit === '万円') {
    const oku = n / 10000;
    if (oku >= 1) {
      const okuText = Number.isInteger(oku) ? String(oku) : oku.toFixed(1).replace(/\.0$/, '');
      return `${okuText}億円`;
    }
  }
  return `${n}${unit}`;
}

function formatCompanyTargets(targets: unknown): string {
  const arr = asArray<Record<string, unknown>>(targets);
  if (!arr.length) return '—';
  const lines = arr
    .map((t, i) => {
      const name = pickFirstText(t.name, t.title, t.label, t.metricName, t.metric, t.kpi, t.item) || `目標${i + 1}`;
      // companyTargets UIでは base が「目標値」。targetValue/value等がある場合のみそちらを優先。
      const valueRaw = t.targetValue ?? t.value ?? t.amount ?? t.target ?? t.goal ?? t.numericValue ?? t.base;
      const unit = pickFirstText(t.unit, t.unitLabel, t.currency);
      const year = normalizeTargetYear(t.dueYear ?? t.targetYear ?? t.year ?? t.fiscalYear ?? t.deadline);
      const note = pickFirstText(t.rationale, t.note, t.memo, t.description, t.reason);
      // 内部ID（issue-...等）は最終本文に混入しやすいため、プロンプトには渡さない。
      const value = formatTargetValueForStory(valueRaw, unit);
      const parts = [
        name,
        value ? `${value}` : '',
        year ? `${year}` : '',
        note ? `${note}` : '',
      ].filter(Boolean);
      return `- ${parts.join('／')}`;
    })
    .filter(Boolean);
  return lines.length ? lines.join('\n') : '—';
}

function formatGenericList(title: string, value: unknown, maxChars = 2800): string {
  const arr = asArray<Record<string, unknown>>(value);
  if (!arr.length) return `${title}: —`;
  const lines = arr.slice(0, 12).map((item, i) => {
    const name = pickFirstText(item.title, item.name, item.label, item.question, item.key) || `${title}${i + 1}`;
    const desc = pickFirstText(item.description, item.body, item.summary, item.answer, item.value, item.reason, item.content, item.text).slice(0, 500);
    return `- ${name}${desc ? `：${desc}` : ''}`;
  });
  return `${title}:\n${lines.join('\n')}`.slice(0, maxChars);
}

/** 複数事業の記述が後半で欠落しないよう、1回答の上限を3000字とする（12問合計 最大36000字） */
const ANSWER12_MAX_CHARS = 3000;

function formatAnswers12(answers12: unknown): string {
  const arr = asArray<Record<string, unknown>>(answers12);
  if (!arr.length) return '—';
  return arr
    .slice(0, 20)
    .map((a, i) => {
      const q =
        getStage2QuestionById(asText(a.id, 40))?.question ||
        pickFirstText(a.question, a.title, a.label, a.prompt) ||
        `Q${i + 1}`;
      const ans = pickFirstText(a.answer, a.value, a.body, a.text, a.response, a.reason).slice(0, ANSWER12_MAX_CHARS);
      const chapter = pickFirstText(a.chapterTitle, a.chapter, a.section, a.category).slice(0, 80);
      return `- ${chapter ? `${chapter} / ` : ''}${q}\n  A: 「${ans || '—'}」`;
    })
    .join('\n');
}

function collectAnswerText(answers12: unknown, maxChars = ANSWER12_MAX_CHARS * 12): string {
  return asArray<Record<string, unknown>>(answers12)
    .map((a) => pickFirstText(a.answer, a.value, a.body, a.text, a.response, a.reason))
    .filter(Boolean)
    .join('\n')
    .slice(0, maxChars);
}

function normalizeTermForKey(term: string): string {
  return normalizeNewlines(term)
    .replace(/[「」『』"“”'`*_#\[\]（）()【】]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toLowerCase();
}

function cleanMustKeepTerm(term: string): string {
  return tidyJa(
    normalizeNewlines(term)
      .replace(/^[\s・\-−、。:：]+/g, '')
      .replace(/[\s・\-−、。:：]+$/g, '')
      .replace(/[「」『』"“”*_#\[\]【】]/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function isGoodMustKeepTerm(term: string): boolean {
  const t = cleanMustKeepTerm(term);
  const key = normalizeTermForKey(t);
  if (!t || key.length < 3 || key.length > 42) return false;
  if (/^(当社|会社|顧客|市場|事業|技術|製品|部品|品質|コスト|納期|成長領域|新市場|重点市場|強み|価値|課題|KPI|AI)$/i.test(t)) return false;
  if (/[。！？\n]/.test(t)) return false;
  if (/^(これ|それ|ため|こと|もの|よう|必要|具体的|以下|次の|特に)$/u.test(t)) return false;
  return /[A-Za-zＡ-Ｚａ-ｚ0-9０-９ァ-ヶー]/u.test(t) || /・|×|／|\/|向け|時代|ユニット|ソリューション|モジュール|システム|市場|領域|用途|顧客価値/u.test(t);
}

function addTermCandidate(target: string[], term: string) {
  const cleaned = cleanMustKeepTerm(term);
  if (!isGoodMustKeepTerm(cleaned)) return;
  const key = normalizeTermForKey(cleaned);
  if (target.some((v) => normalizeTermForKey(v) === key)) return;
  target.push(cleaned);
}

/**
 * 12問回答から、その会社固有の戦略語を汎用的に抽出する。
 * 特定企業・特定業界の単語は固定しない。引用、強調、頻出する複合語、英字/カタカナ混じりの語を優先する。
 */
function extractMustKeepTerms(answers12: unknown, max = 10): string[] {
  const source = collectAnswerText(answers12);
  if (!source) return [];

  const terms: string[] = [];
  const sourceLines = normalizeNewlines(source)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  // ユーザーが引用符・強調で示した表現は、戦略上のこだわりである可能性が高い。
  const quotedPatterns = [
    /「([^」]{3,60})」/g,
    /『([^』]{3,60})』/g,
    /\*\*([^*]{3,60})\*\*/g,
  ];
  for (const pattern of quotedPatterns) {
    for (const match of source.matchAll(pattern)) addTermCandidate(terms, match[1]);
  }

  // 英字・数字・カタカナを含む複合語、用途名、技術名、市場名を拾う。
  const compoundPatterns = [
    /[A-Za-z][A-Za-z0-9・\-／\/]*[一-龠ぁ-んァ-ヶーA-Za-z0-9・\-／\/]{1,32}/g,
    /[ァ-ヶーA-Za-z0-9・\-／\/]{2,30}(?:市場|領域|用途|向け|技術|ユニット|ソリューション|モジュール|システム|機器|部品|基盤)/g,
    /[一-龠ぁ-んァ-ヶーA-Za-z0-9・\-／\/]{2,30}(?:時代|市場|領域|用途|向け|技術|ユニット|ソリューション|モジュール|システム|基盤)/g,
    /[一-龠ぁ-んァ-ヶーA-Za-z0-9]{1,20}[・×／\/][一-龠ぁ-んァ-ヶーA-Za-z0-9・×／\/]{1,28}/g,
  ];
  for (const pattern of compoundPatterns) {
    for (const match of source.matchAll(pattern)) addTermCandidate(terms, match[0]);
  }

  // 「AではなくB」「AからBへ」のB側は、目指す姿・転換先になりやすい。
  for (const line of sourceLines) {
    const contrast = line.match(/ではなく、?\s*([^。！？\n]{3,50})/);
    if (contrast?.[1]) addTermCandidate(terms, contrast[1]);
    const shift = line.match(/から「?([^」。\n]{3,50})」?\s*へ/);
    if (shift?.[1]) addTermCandidate(terms, shift[1]);
  }

  // 似た短語が長語に含まれる場合は長語を優先する。
  return terms
    .filter((term, index, arr) => {
      const key = normalizeTermForKey(term);
      return !arr.some((other, otherIndex) => otherIndex !== index && normalizeTermForKey(other).includes(key) && normalizeTermForKey(other).length > key.length);
    })
    .slice(0, max);
}

function formatStrategicSpineForPrompt(mustKeepTerms: string[]): string {
  if (!mustKeepTerms.length) return '入力にある顧客課題や強みから選択を具体化する。';
  return `回答から機械抽出した候補：${mustKeepTerms.join('、')}。回答原文の文脈と肯否を優先し、実際に重視された内容を第2章の資源配分と第3章の顧客価値に結びつける。`;
}

function formatStoryDraft(storyDraft: unknown): string {
  const arr = asArray<Record<string, unknown>>(storyDraft);
  if (!arr.length) return asText(storyDraft, 2000) || '—';
  return arr
    .slice(0, 4)
    .map((s, i) => {
      const title = pickFirstText(s.title, s.heading, s.chapterTitle) || TITLE_TEMPLATES[i] || `章${i + 1}`;
      const body = pickFirstText(s.body, s.content, s.text, s.summary).slice(0, 700);
      return `【${title}】\n${body || '—'}`;
    })
    .join('\n\n');
}

function formatSelectedWinPattern(candidates: unknown, selectedId: unknown): string {
  const arr = asArray<Record<string, unknown>>(candidates);
  const selected = asText(selectedId, 120);
  if (!arr.length) return '—';
  const explicit = arr.find((x) => [x.id, x.key, x.patternId, x.value].some((v) => selected && asText(v, 120) === selected))
    ?? arr.find((x) => x.selected === true || x.isSelected === true);
  const material = explicit ? [explicit] : arr.slice(0, 5);
  return material.map((hit, index) => {
    const name = pickFirstText(hit.title, hit.name, hit.label, hit.patternName) || `候補${index + 1}`;
    const desc = omitDraftRevenueShare(pickFirstText(hit.rationale, hit.description, hit.summary, hit.reason, hit.body)).slice(0, 900);
    const tradeoffs = omitDraftRevenueShare(pickFirstText(hit.tradeoffs, hit.tradeoff)).slice(0, 900);
    const kpi = asArray(hit.valueDriverKPIs ?? hit.kpis ?? hit.metrics)
      .map((x) => (typeof x === 'string' ? x : pickFirstText((x as any)?.name, (x as any)?.title, (x as any)?.label)))
      .filter(Boolean).join('、');
    return [`${explicit ? '選択済み' : `議論候補${index + 1}`}：${name}`, desc ? `戦略の方向性・根拠・判断=${desc}` : '', tradeoffs ? `判断条件・留意点=${tradeoffs}` : '', kpi ? `価値指標=${kpi}` : ''].filter(Boolean).join('\n');
  }).join('\n\n');
}

function formatUnknownForPrompt(value: unknown, maxChars = 2200): string {
  if (value == null) return '—';
  if (typeof value === 'string') return asText(value, maxChars) || '—';
  try {
    return JSON.stringify(safeSerialize(value), null, 2).slice(0, maxChars);
  } catch {
    return asText(value, maxChars) || '—';
  }
}


function compactStrategicDraftForPrompt(storyDraft: unknown): string {
  const raw = omitDraftRevenueShare(formatStoryDraft(storyDraft));
  if (raw === '—') return raw;
  return raw.slice(0, 2600) || '—';
}

function cleanFinalStoryArtifacts(text: string): string {
  if (!text) return text;
  let out = normalizeNewlines(text);
  out = out.replace(/^.*North\s*Star未入力.*$/gim, '');
  out = out.replace(/^.*ノーススター未入力.*$/gim, '');
  out = out.replace(/【DEBUG】[^\n]*/g, '');
  out = out.replace(/\[DEBUG\][^\n]*/gi, '');
  out = out.replace(/debug[:：][^\n]*/gi, '');
  out = out.replace(/\(?fact-seg-?\d+\)?/gi, '');
  out = out.replace(/論点ID[:：]?\s*issue-[^\s）)]+/gi, '');
  out = out.replace(/。。。+/g, '。');
  out = out.replace(/。{2,}/g, '。');
  out = out.replace(/！{2,}/g, '！');
  out = out.replace(/？{2,}/g, '？');
  out = out.replace(/■\s*社員への直接的な呼びかけ[:：]?\s*/g, '');
  out = out.replace(/■\s*経営としての意思宣言[:：]?\s*/g, '');
  out = out.replace(/社員への直接的な呼びかけ[:：]?\s*/g, '');
  out = out.replace(/経営としての意思宣言[:：]?\s*/g, '');
  out = out.replace(/となりますんだ/g, 'となります');
  out = out.replace(/なりますんだ/g, 'なります');
  out = out.replace(/ですんだ/g, 'です');
  out = out.replace(/[ \t]+\n/g, '\n');
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  return tidyJa(out);
}


/* =========================
 * OpenAI 呼び出し（JSON強制＋条件付きフォールバック）
 * =======================*/
type ChatArgs = {
  model: string;
  temperature: number;
  max_tokens?: number;
  timeoutMs?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  system: string;
  user: string;
  allowFallback?: boolean;
  processKey?: keyof typeof MODEL_CONFIGURATIONS;
  onResponseMeta?: (meta: { finishReason: string | null; completionTokens?: number; contentLength: number }) => void;
};

async function callOpenAIChat(args: ChatArgs): Promise<string> {
  const {
    model,
    temperature,
    max_tokens,
    timeoutMs = 52_000,
    presence_penalty = 0.2,
    frequency_penalty = 0.2,
    system,
    user,
    allowFallback = false,
    processKey,
  } = args;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let base: ChatCompletionCreateParamsNonStreaming;

  if (processKey) {
    // processKey が指定されている場合は getOpenAIModelParamsForProcess() を使用
    const modelParams = getOpenAIModelParamsForProcess(processKey, {
      temperature,
      presencePenalty: presence_penalty,
      frequencyPenalty: frequency_penalty,
    });
    base = {
      ...modelParams,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    };
  } else {
    // 既存ロジック（互換性のため）
    base = {
      model,
      ...(max_tokens === undefined ? {} : getTokenLimitParam(model, max_tokens)),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      ...(model === AI_MODELS.reasoning
        ? { response_format: { type: 'json_object' as const } }
        : {}),
      reasoning_effort: 'low',
    };
  }

  try {
    const resp = await openai.chat.completions.create(base, {
      signal: controller.signal,
      timeout: timeoutMs,
      maxRetries: 0,
    });
    clearTimeout(timer);
    const choice = resp.choices?.[0];
    const content = choice?.message?.content?.trim() ?? '';
    args.onResponseMeta?.({
      finishReason: choice?.finish_reason ?? null,
      completionTokens: resp.usage?.completion_tokens,
      contentLength: content.length,
    });
    if ((processKey === 'stage2Final' || processKey === 'stage2FinalAutoPilot' || processKey === 'stage2FinalRepair') &&
        (!content || choice?.finish_reason === 'length' || choice?.finish_reason === 'content_filter')) {
      console.warn('[stage2/generate-final] incomplete model response', {
        process: processKey, finishReason: choice?.finish_reason, completionTokens: resp.usage?.completion_tokens,
      });
    }
    return content;
  } catch (e: any) {
    clearTimeout(timer);
    const isAbort = e?.name === 'AbortError';
    const status =
      e?.status ?? e?.response?.status ?? (isAbort ? 504 : 500);
    // 429/5xx かつ allowFallback === true の場合のみfallback
    // AbortError は本番 maxDuration を超えやすいため再試行しない。
    if (!isAbort && (status === 429 || status >= 500) && allowFallback) {
      const fallbackModel = AI_MODELS.lightweight;
      if (base.reasoning_effort !== 'low') {
        return await callOpenAIChat({
          ...args,
          model: fallbackModel,
          processKey: undefined,
          allowFallback: false,
          timeoutMs: Math.min(timeoutMs, 24_000),
        });
      }
    }
    throw {
      status,
      message: e?.message || 'OpenAI error',
      type: 'openai_error',
      raw: safeSerialize(e),
    };
  }
}

/* =========================
 * 軽い正規化＆ブリッジ補助
 * =======================*/
type SectionLike = { heading?: string; body?: string };

function getUniqueSegmentNames(segmentsText?: string): string[] {
  const raw = asText(segmentsText, 800);
  if (!raw || raw === '—') return [];
  const seen = new Set<string>();
  return raw
    .split(/[、・,，/／\n]+/)
    .map((x) => x.trim())
    .filter((x) => x && x !== '—')
    .filter((x) => {
      if (seen.has(x)) return false;
      seen.add(x);
      return true;
    })
    .slice(0, 6);
}

const FINAL_STORY_GUIDANCE = [
  STRATEGY, FUTURE,
  '経営者と部門長と現場社員が判断を共有する文章として、自然で読みやすい「だ・である」調で書く。専門用語や長い一文を避け、経営の主語を明らかにし、各段落で一つの判断を前に進める。前の段落の事実や問いを次の段落で受け、事実を並べるだけで終わらせない。',
  '読み手が本文だけを読んで「なぜ変えるのか」「会社は何を優先するのか」「自分の事業・部門は何から始めるのか」を説明できることを完成条件とする。章ごとにこの答えを重複させず、第1章で理由、第2章で全社の優先順位、第4章で部門の最初の判断・行動へつなぐ。',
  '第1章は、現状の延長で何が危ういかを軸に、象徴的な事実、その事実が示す経営上の意味、判断を遅らせたときに失い得るもの、今決めるべきことを因果でつなぐ。危機を誇張せず、次章の選択が必要な理由まで伝える。',
  '第2章は、会社として最初に強化または立て直すもの、利益を守るもの、条件を満たせば伸ばすものを優先順位つきで示す。どの顧客・用途を優先し、どの強みで応え、資源をどこに振り向けるかを入力が支える範囲で選ぶ。「把握する」「確認する」「検討する」は手段として扱い、確認によって何を判断するのかを示す。',
  '本文は現場社員にも伝わる平易な言葉にする。数値や分析用語を続けて並べず、数字が示す経営上の意味と、読み手の判断にどう関係するかを添える。条件付き試算は条件を先に明示し、予測や確定目標のように見せない。',
  '別々の課題・回答・事業情報に出てきた製品、顧客、受注テーマを、同じ案件や事業の関係として結び付けない。関係が同じ入力項目内に明記されている場合だけ統合して書く。',
  '数字は経営判断の根拠として文中に置く。比較する実績と目標の年度・単位・範囲を明示し、実績同士の差は同じ指標・範囲で比較する。別途提示された検算済みの条件付き試算は、その前提と経営上の意味を伴って第1章に反映する。確認済みの事実と見立ては区別する。未確認事項は判断が変わる箇所に絞り、内部ラベルや執筆指示は本文に入れない。',
].join('\n');

type ResponseMeta = { finishReason: string | null; completionTokens?: number; contentLength: number };

function logChapterAttempt(attempt: string, meta: ResponseMeta | undefined, extra: Record<string, unknown> = {}) {
  console.info('[stage2/generate-final] chapter attempt', {
    attempt,
    finishReason: meta?.finishReason ?? null,
    completionTokens: meta?.completionTokens,
    contentLength: meta?.contentLength,
    ...extra,
  });
}

function parseFinalStorySections(raw: string): { heading: string; body: string }[] {
  const parsed = extractJsonLoose<{ sections?: SectionLike[] }>(raw);
  const chapters = Array.isArray(parsed?.sections) ? parsed.sections : [];
  return SIMPLE_HEADS.map((heading, index) => {
    const matches = chapters.filter((chapter) => {
      const title = asText(chapter?.heading);
      return title === heading || title === TITLE_TEMPLATES[index];
    });
    const body = matches.length === 1 && typeof matches[0].body === 'string'
      ? cleanFinalStoryArtifacts(asText(matches[0].body))
      : '';
    return { heading, body };
  });
}

function findIncompleteChapters(sections: { heading: string; body: string }[]) {
  const internalLabel = /^\s*(?:業種|売上高?|人数|[MVSWOT]|Val)\s*[=＝]/imu;
  const writingInstruction = /事業セグメントが未入力の場合|第[1-4１-４一二三四]章では[^。\n]*必ず[^。\n]*(?:書く|明示する)/u;
  const legacyPhrases = [
    '当社が選ぶべき戦い方は、既存事業を個別に改善し続けることではない。',
    '事業別・部門別ではの役割',
    'したがって第3章では、目指す未来を「顧客から選ばれる理由」',
    '経営会議では、経営会議や部門レビュー',
  ];
  return sections.filter(({ heading, body }) => (
    body.trim().length < 15 || !body.includes('。') ||
    (heading === SIMPLE_HEADS[0] && !hasSubstantiveChapterOne(body)) ||
    internalLabel.test(body) || writingInstruction.test(body) ||
    legacyPhrases.some((phrase) => body.includes(phrase))
  )).map(({ heading }) => heading);
}

/* =========================
 * ルート
 * =======================*/
export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const elapsedMs = () => Date.now() - startedAt;
  const remainingMs = () => 88_000 - elapsedMs();
  const hasBudget = (reserveMs: number) => remainingMs() >= reserveMs;

  try {
    if (!process.env.OPENAI_API_KEY) {
      return new NextResponse(
        JSON.stringify({ error: 'OPENAI_API_KEY is missing' }),
        {
          status: 500,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }

    // Bearer token authentication
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    // ★ strategyDataId を取得・必須チェック
    const requestedStrategyDataId = pickFirstText(
      body.strategyDataId,
      body.strategy_data_id,
      body.strategyId,
      body.strategy_id,
    );

    if (!requestedStrategyDataId) {
      return NextResponse.json(
        {
          error: 'missing_strategy_data_id',
          message: 'STAGE2 final story generation requires strategyDataId.',
        },
        { status: 400 }
      );
    }

    // ★ strategy_data.company_id を取得
    const { data: strategyRecord, error: strategyError } = await admin
      .from('strategy_data')
      .select('company_id')
      .eq('id', requestedStrategyDataId)
      .maybeSingle();

    if (strategyError || !strategyRecord || !strategyRecord.company_id) {
      return NextResponse.json(
        { error: 'strategy_data_not_found', message: 'strategyDataId does not exist' },
        { status: 404 }
      );
    }

    const strategyCompanyId = strategyRecord.company_id;

    // ★ strategyCompanyId を明示指定して membership を検証
    const membership = await requireMembership(admin, userId, strategyCompanyId);
    if (!membership) {
      return NextResponse.json({ error: 'not_a_member', message: 'User is not a member of this company' }, { status: 403 });
    }

    // ★ Role チェック: manager 以上のみ許可
    try {
      await assertMinRole(membership, 'manager');
    } catch {
      return NextResponse.json({ error: 'insufficient_role' }, { status: 403 });
    }

    const autoPilot = body.autoPilot === true;
    if (autoPilot && !canRunAutoPilot(membership.role)) {
      return NextResponse.json({ error: 'insufficient_role' }, { status: 403 });
    }

    const requestedCompanyId = strategyCompanyId;

    const mvv = asRecord(body.mvv);
    const swot = asRecord(body.swot);

    // 旧形式（トップレベル）と現行STAGE2画面形式（mvv/swot/companyTargets等）の両方を受け取る。
    const thought = body.thought ?? mvv.thought;
    const mission = body.mission ?? mvv.mission;
    const vision = body.vision ?? mvv.vision;
    const value = body.value ?? mvv.value;
    const industry = body.industry;
    const revenue = body.revenue;
    const employees = body.employees;
    const strength = body.strength ?? swot.strength;
    const weakness = body.weakness ?? swot.weakness;
    const opportunity = body.opportunity ?? swot.opportunity;
    const threat = body.threat ?? swot.threat;
    const csvFinanceData = body.csvFinanceData;
    const answers2 = body.answers2;
    const answers12 = body.answers12;
    const companyTargets = body.companyTargets ?? body.performanceGoals ?? body.targetMetrics ?? body.businessTargets;
    const northStar = body.northStar ?? body.northStarMetric ?? body.finalGoal;
    const storyDraft = body.storyDraft;
    const winPatternsCandidate = body.winPatternsCandidate;
    const selectedWinPatternId = body.selectedWinPatternId;
    const swotSuggestions = asRecord(body.swotSuggestions);
    const issueBlocks = body.issueBlocks;
    const metricsSummary = body.metricsSummary;
    const segments = body.segments;
    const businessSegments = body.businessSegments;
    const temperature = typeof body.temperature === 'number' ? Math.min(0.45, Math.max(0.25, body.temperature)) : 0.4;
    const budgets = body.budgets; // 互換のため残置
    const patterns = body.patterns; // string[] | WinningPatternKey[]
    const portfolio = body.portfolio; // 旧形式 { businesses: [...], focus?: string }
    const businessPortfolio = portfolioForStrategy(body.businessPortfolio); // 新形式 BusinessPortfolioItem[]（任意）

    const ceoInput = asText(body.ceoIntent, 2000);
    const ceoProposal = isStage2AiProposal(ceoInput) ? ceoInput : '';
    const ceoIntent = ceoProposal ? '' : ceoInput;

    const fin = buildFinanceSummary(csvFinanceData);
    const industryJp = safeGetIndustryLabel(
      typeof industry === 'string' ? industry : '',
      { full: true },
    );

    const finMini =
      fin != null
        ? {
            year: fin.latestYear,
            sales: fin.latestSales,
            sales_unit: fin.latestSales == null ? undefined : '百万円',
            operating_profit: fin.latestOpProfit,
            operating_profit_unit: fin.latestOpProfit == null ? undefined : '百万円',
            opm: fin.latestOpMargin,
            rev_cagr: fin.revCagrPct,
            trend: fin.trend,
          }
        : null;

    const profitScenarios = buildStrategyProfitScenarios(
      finMini && typeof finMini.year === 'number'
        ? { year: finMini.year, sales: finMini.sales, operatingProfit: finMini.operating_profit }
        : undefined,
      body.confirmedYenYears,
      companyTargets,
      asArray(asRecord(businessPortfolio).units),
    );
    const checkedProfitScenario = missingProfitScenarioProse('', profitScenarios);

    const patternsArr: string[] = Array.isArray(patterns)
      ? (patterns as Array<string | WinningPatternKey>).map((p) => String(p))
      : [];
    const patternsLine = patternsArr.length ? patternsArr.join(', ') : '—';

    // 旧 portfolio / 新 businessPortfolio を統合して正規化
    const normalizedPortfolio = normalizePortfolioInput(portfolio, businessPortfolio);

    void budgets; // 未使用（互換のため残置）

    /* ---------- System ---------- */
    const systemPrompt = `
${FINAL_STORY_GUIDANCE}
- 人が入力した12問回答と経営者の思いは経営意思の材料とする。AIの仮回答とAutoPilot仮案は検討材料として扱い、本人の発言・判断・採択済み方針にしない。MVVなどの入力に仮案の表示がある場合も同様。
- 財務・事業の事実は登録実績を優先する。経営意思が確認できない場合は、優先課題の判断案、根拠、条件をつないで企業固有の戦略仮説を示す。経営意思と判断案に違いがある場合は、その理由や決めるべき点を明確にする。
- 本文には「STAGE」「ステージ」などの社内の工程名を書かない。経営者の言葉（事業・部門・投資・KPI・経営会議）で書く。
- 業績目標（売上・営業利益）の数値は【業績目標】に書かれた値をそのまま使う。売上・営業利益の実績と目標は年度、単位、全社か事業別かを明示して区別する。本文には判断に必要な数字を選び、目標表を繰り返さない。
- 独立した入力項目に同じ会社・事業の語が出ても、それだけで事業・製品・顧客・受注機会の関係を推定しない。関係を述べる場合は、同じ入力項目または明示された回答内に結び付きが書かれていることを確認する。
- たたき台の課題は1件ずつ別の判断単位として扱う。ある課題の根拠・対象・条件を別の課題へ移したり、複数課題を一つの市場・製品案件に統合したりしない。関係が明示されていない場合は、別の論点として書く。
- 資源配分は「人材」「お金・投資」「経営や組織の時間」の3つを必ず確認する。入力に人材不足、人材配置、能力不足の記述がある場合は、全社戦略上の人材配分・確保・育成の方向性として1〜2文で必ず反映する。担当者配置などの詳細は事業別・部門別に残す。
- 90日アクション、分析メモ、箇条書き素材、内部IDは本文に出さない。
- 入力から推論した内容は提案である。
- その内容は「考えられる方向」「戦略仮説」として書き、経営者自身の回答として断定しない。経営者の回答と企業データ由来の内容を区別する。

【複数事業の扱い】
- 12問回答に「A事業：」「B事業：」など、具体的な事業名や区分が明示されている場合は、その区分を分析単位として優先する。
- ユーザーが示した事業区分を、勝手に分割・統合・置換しない。
- A事業とB事業の間で、人・お金・時間をどう配分するかの単位で整理する。
- 各事業の役割・強み・顧客・課題の違いを識別し、事業別の要約で終わらせない。
- 会社全体として「どの事業を伸ばすか」「どの事業を維持するか」「どの事業を見直すか」「人・お金・時間をどこへ重点配分するか」まで統合して書く。
- 事業の区切りがない回答は、事業別に分けず全社の回答として扱う。

【全社戦略と事業別戦略の境界】
- 全社戦略で示すもの：どの事業を伸ばすか、維持するか、見直すか、どこへ人・お金・時間を重点配分するか、会社全体として何を優先するか。
- 事業別・部門別の展開に残すもの（本文で過度に踏み込まない）：担当者別の役割、部門別の具体的行動、月次の運用方法、案件別の管理方法、詳細な実行手順。

【出力】
JSONのみ。スキーマ：
{
  "sections":[
    {"heading":"なぜ今","body":"..."},
    {"heading":"どう戦う","body":"..."},
    {"heading":"どんな未来","body":"..."},
    {"heading":"どう実行する","body":"..."}
  ]
}
`.trim();

    /* ---------- User（素材） ---------- */
    // ★ prompt.txt指示：strategicIntentDigest を12問回答から抽出（最優先素材として渡す）
    const { human: humanAnswers, ai: proposalAnswers } = splitStage2Answers(answers12);
    const strategicIntentDigest = extractStrategicIntentDigest(humanAnswers);

    const answersRichFromAnswers2 = buildAnswersRich(
      Array.isArray(answers2) ? (answers2 as ChapterAnswers[]) : []
    );
    const answersRichFromAnswers12 = formatAnswers12(humanAnswers);
    const answersRich = [
      answersRichFromAnswers2,
      answersRichFromAnswers12 !== '—' ? answersRichFromAnswers12 : '',
    ]
      .filter(Boolean)
      .join('\n');
    const proposalMaterial = [
      ceoProposal,
      buildAnswersRich(Array.isArray(answers2) ? answers2 as ChapterAnswers[] : [], true),
      proposalAnswers.length ? formatAnswers12(proposalAnswers) : '',
    ].filter(Boolean).join('\n');
    const mustKeepTerms = extractMustKeepTerms(humanAnswers);
    const strategicSpineText = formatStrategicSpineForPrompt(mustKeepTerms);

    const companyTargetsText = formatCompanyTargets(companyTargets);
    const selectedWinPatternText = formatSelectedWinPattern(winPatternsCandidate, selectedWinPatternId);
    const issueAnalysis = asRecord(swotSuggestions.issueAnalysis);
    const latestIssueRows = asArray<Record<string, unknown>>(issueAnalysis.issues)
      .filter((issue) => issue && typeof issue === 'object')
      .sort((a, b) => (Number(a.priority) || 5) - (Number(b.priority) || 5))
      .slice(0, 5).map((issue) => {
      const edits = asRecord(asRecord(swotSuggestions.issueEdits)[String(issue.id ?? '')]);
      const baseValue = asRecord(swotSuggestions.issueEditBases)[String(issue.id ?? '')];
      const base = baseValue ? asRecord(baseValue) : undefined;
      const field = (key: string, max: number) => asText(issueEditMatchesLatest(base as any, issue as any) ? edits[key] ?? issue[key] : issue[key], max);
      return { id: asText(issue.id, 100), origin: '最新AI分析（ユーザー編集フィールドを反映）', scope: field('scope', 60), business: pickFirstText(field('businessName', 100), field('segmentName', 100), field('businessUnit', 100)), title: field('title', 160), content: field('content', 900), importance: field('importance', 500), impact: field('impact', 500), evidence: field('evidence', 500), crossSwot: field('crossSwot', 500), unknowns: field('unknowns', 350), priority: Number(issue.priority) || 5 };
    });
    const latestIssueIds = new Set(latestIssueRows.map((issue) => issue.id));
    const retainedEditedRows = Object.entries(asRecord(swotSuggestions.issueEditBases)).filter(([id, baseValue]) => {
      const base = asRecord(baseValue);
      const edits = asRecord(asRecord(swotSuggestions.issueEdits)[id]);
      const latest = asArray<Record<string, unknown>>(issueAnalysis.issues).find((issue) => String(issue.id ?? '') === id);
      return (!latestIssueIds.has(id) || !issueEditMatchesLatest(base as any, latest as any)) && Object.entries(edits).some(([key, value]) => value !== base[key]);
    }).slice(0, 5).map(([id, baseValue]) => {
      const base = asRecord(baseValue);
      const edits = asRecord(asRecord(swotSuggestions.issueEdits)[id]);
      const field = (key: string, max: number) => asText(edits[key] ?? base[key], max);
      return { id: asText(id, 100), origin: '前回分析から保持した経営者編集（最新AI案とは別）', scope: field('scope', 60), business: pickFirstText(field('businessName', 100), field('segmentName', 100), field('businessUnit', 100)), title: field('title', 160), content: field('content', 900), importance: field('importance', 500), impact: field('impact', 500), evidence: field('evidence', 500), crossSwot: field('crossSwot', 500), unknowns: field('unknowns', 350), priority: Number(base.priority) || 5 };
    });
    const issueRows = [...latestIssueRows, ...retainedEditedRows];
    const managementIssuesText = issueRows.length ? JSON.stringify(issueRows.map((issue, index) => ({
      issueNumber: index + 1, origin: issue.origin, scope: issue.scope || '未指定', business: issue.business || '未指定', priority: issue.priority, title: issue.title,
      decision: issue.content, reason: issue.importance, evidence: issue.evidence,
      financialImpact: issue.impact, strategicImplication: issue.crossSwot, decisionConditions: issue.unknowns,
    }))) : '—';
    const evidence = asRecord(swotSuggestions.evidence);
    const findings = asArray<Record<string, unknown>>(evidence.findings).slice(0, 10).map((f) => ({ sourceIndex: Number(f.sourceIndex), theme: asText(f.theme, 100), statement: asText(f.statement, 450) }));
    const referenced = new Set(findings.map((f) => f.sourceIndex).filter(Number.isFinite));
    const sourceRows = asArray<Record<string, unknown>>(swotSuggestions.sources).filter((s) => referenced.has(Number(s.index))).slice(0, 8).map((s) => ({ index: Number(s.index), title: asText(s.title, 160), url: asText(s.url, 500), verified: s.contentVerified === true }));
    const externalEvidenceText = JSON.stringify({ findings, sources: sourceRows });
    const storyDraftText = compactStrategicDraftForPrompt(storyDraft);
    const issueBlocksText = formatGenericList('STAGE1論点', issueBlocks);
    const metricsSummaryText = formatUnknownForPrompt(metricsSummary, 2200);
    const segmentsText = [
      ...asArray(segments).map((x) => asText(x, 80)).filter(Boolean),
      ...asArray<Record<string, unknown>>(businessSegments).map((x) => pickFirstText(x.name, x.title, x.segmentName)).filter(Boolean),
    ]
      .slice(0, 12)
      .join('、') || '—';

    const portfolioSummary = (() => {
      const p = normalizedPortfolio as any;
      if (!p?.businesses?.length) return '—';
      const list = (p.businesses as any[])
        .slice(0, 8)
        .map((b) => {
          const name = b?.name ?? '（名称未設定の事業）';
          const bits: string[] = [];
          if (typeof b?.revenueShare === 'number')
            bits.push(`${b.fiscalYear ? `${b.fiscalYear}年度の全社` : ''}売上比${b.revenueShare}%`);
          if (typeof b?.growth === 'number')
            bits.push(`成長${b.growth}%`);
          if (typeof b?.margin === 'number')
            bits.push(`利益率${b.margin}%`);
          return bits.length ? `${name}（${bits.join(' / ')}）` : name;
        })
        .filter(Boolean)
        .join('・');
      const focus = p?.focus ? `（注力=${p.focus}）` : '';
      return list ? `${list}${focus}` : '—';
    })();

    const portfolioIntegrationGuide = buildPortfolioIntegrationGuide({
      portfolio: normalizedPortfolio,
      segmentsText,
      businessSegments,
      mustKeepTerms,
    });

    const userPrompt = `
【会社】業種=${industryJp || (typeof industry === 'string' ? industry : '—')}／売上=${revenue ? `${revenue}百万円` : '—'}／人数=${employees ? `${employees}人` : '—'}
【MVV】M=${sanitize(mission, 300) || '—'}／V=${sanitize(vision, 300) || '—'}／Val=${sanitize(value, 300) || '—'}
【North Star】${sanitize(northStar, 500) || '—'}
【SWOT】S=${swotBullets(strength, 3000).text || '—'}／W=${swotBullets(weakness, 3000).text || '—'}／O=${swotBullets(opportunity, 3000).text || '—'}／T=${swotBullets(threat, 3000).text || '—'}
【事業・セグメント】${segmentsText}
【勝ちパターン】${patternsLine}
【勝ち筋候補（明示選択がある場合のみ選択済みとして扱う）】
${selectedWinPatternText}
【たたき台の優先判断・根拠・判断条件（編集内容を反映）】
${managementIssuesText}
各項目は別々の判断単位である。1つの項目に書かれた根拠・対象・条件だけを、その項目の判断に結び付ける。別項目の事業名・製品名・顧客名・市場機会を借りて、入力にない関係を作らない。設備・既存能力・先行投資の条件も、記載された同一課題に限定する。第1章では最優先判断を支える事実と業績への影響を保ち、試算は前提とともに扱う。第2章では何を優先し、何を条件付きとするかを示す。条件は第4章の判断・実行に接続する。根拠のある比較を単なる確認事項に置き換えない。
【外部環境分析の根拠・出典（未採用O/Tは仮説）】
${externalEvidenceText}
【事業ポートフォリオ】${portfolioSummary}
売上構成比は、年度と分母を確認できる登録財務に基づくものだけを実績として扱う。たたき台やAI分析にある比率のみを根拠にしない。
【事業統合・成長シフト仮説】
${portfolioIntegrationGuide}
この欄の提案を実行済み事実や、個別の受注案件の顧客・製品対応関係として扱わない。複数事業・事業課題を結び付けるのは、その関係が入力に明記されている場合だけとする。
【業績目標（最優先。年度・数値・単位を改変禁止）】
${companyTargetsText}
【経営者の思い(断片)】${sanitize(thought, 1000) || '—'}

【fin_json】
${JSON.stringify(finMini)}

【検算済みの利益試算（実績や予測ではなく、明記した前提での試算）】
${checkedProfitScenario || '—'}

【metricsSummary】
${metricsSummaryText}

【STAGE1論点】
${issueBlocksText}

【たたき台ストーリー】
${storyDraftText}

【経営意思ダイジェスト（人が入力した12問回答から抽出）】
${strategicIntentDigest ? JSON.stringify(strategicIntentDigest, null, 2) : '—'}

【重要語（12問回答から自動抽出：一般語に丸めず保持）】
${mustKeepTerms.length ? mustKeepTerms.map((term) => `- ${term}`).join('\n') : '—'}

【戦略の背骨（重要語をどう使うか）】
${strategicSpineText}

【経営者の原点・譲れない価値観・実現したい未来（ceoIntent）】
${ceoIntent ? sanitize(ceoIntent, 2000) : '—'}
${ceoIntent ? `
使用方針：
- 人が入力した12問回答は本人の経営意思を理解する材料とする
- ceoIntentは「なぜこの戦略か」「譲れない価値観」「実現したい未来」を深める補足情報
- ceoIntentの内容をそのまま繰り返さない
- 12問回答と同じ内容は重複させない
- ceoIntentから市場・数値・KPI等の新しい事実を作らない
- 原点・価値観はceoIntentを優先し、事業や業績の事実は登録資料で裏付ける
- 「なぜ今」「どんな未来」「社員の判断と全社成果がどうつながるか」など、意味のある箇所にだけ反映` : ''}

【経営意思（人が入力した質問＋回答）】
${answersRich || '—'}

【AIが作成した未確認の仮回答・方針案（経営者の意思ではない）】
${proposalMaterial || '—'}

【出力仕様】上記の制約・形式を厳守。`.trim();

    /* ---------- OpenAI 呼び出し or ヒューリスティック ---------- */
    let raw = '';
    const usedModel = AI_MODELS.reasoning;
    const primaryProcess = autoPilot ? 'stage2FinalAutoPilot' : 'stage2Final';
    const firstRepairBudgetMs = 19_000;
    const additionalRepairBudgetMs = 15_000;
    const repairBudgetMs = firstRepairBudgetMs + additionalRepairBudgetMs;

    // ★ ログ記録（データ混入デバッグ用）
    console.log('[stage2/generate-final] OpenAI call info', {
      requestId: req.headers.get('x-request-id') || 'unknown',
      userId: userId?.slice(0, 8),
      companyId: requestedCompanyId?.slice(0, 8),
      strategyDataId: requestedStrategyDataId?.slice(0, 8),
      answers2Count: Array.isArray(answers2) ? answers2.length : 0,
      answers12Count: Array.isArray(answers12) ? answers12.length : 0,
      answersRichLength: answersRich.length,
      mustKeepTermsCount: mustKeepTerms.length,
      portfolioIntegrationGuideLength: portfolioIntegrationGuide.length,
      hasStoryDraft: !!storyDraft,
      hasFinanceData: !!fin,
      suspiciousKeywordFlags: checkSuspiciousKeywords(userPrompt),
      promptLength: userPrompt.length,
    });

    // 【入力充足度ログ】OpenAI呼び出し直前に観測ログを出力
    const requestId = req.headers.get('x-request-id') || `req_${Date.now()}`;
    const hasCompanyInfo = !!(mission || vision || value);
    const hasStage1Context = !!(northStar || mission);
    const hasStage2Answers =
      (Array.isArray(answers2) && answers2.length > 0) ||
      (Array.isArray(answers12) && answers12.length > 0);
    const hasStage2Story = !!storyDraft;

    // ★ 全社戦略では部門情報は必須ではないため、businessSegments から判定
    const hasStage3Context = Array.isArray(businessSegments) && businessSegments.length > 0;
    const hasStage4Context = (normalizedPortfolio?.businesses?.length ?? 0) > 0;

    // meaningfulInputScore（0-100）：データ充足度を簡易スコア化
    const inputFlags = [hasCompanyInfo, hasStage1Context, hasStage2Answers, hasStage2Story, hasStage3Context, hasStage4Context];
    const meaningfulInputScore = Math.round((inputFlags.filter(Boolean).length / inputFlags.length) * 100);

    const suspiciousKeywords = checkSuspiciousKeywords(userPrompt);

    logInputGuard({
      requestId,
      apiName: 'stage2/generate-final',
      companyId: requestedCompanyId,
      strategyId: requestedStrategyDataId,
      meaningfulInputScore,
      hasCompanyInfo,
      hasStage1Context,
      hasStage2Answers,
      hasStage2Story,
      hasStage3Context,
      hasStage4Context,
      promptLength: userPrompt.length,
      suspiciousKeywordFlags: suspiciousKeywords,
    });

    let primaryMeta: ResponseMeta | undefined;
    try {
      if (process.env.NODE_ENV === 'development' || process.env.DEBUG_AI_MODELS === '1') {
        console.log(`[AI] stage2-final-strategy → ${AI_MODELS.reasoning}`);
      }
      const primaryTimeoutMs = autoPilot
        ? Math.min(42_000, remainingMs() - repairBudgetMs - 2_000)
        : 52_000;
      if (primaryTimeoutMs >= 5_000) {
        raw = await callOpenAIChat({
          model: AI_MODELS.reasoning,
          temperature:
            typeof temperature === 'number' && Number.isFinite(temperature)
              ? (temperature as number)
              : 0.4,
          timeoutMs: primaryTimeoutMs,
          presence_penalty: 0.2,
          frequency_penalty: 0.2,
          system: systemPrompt +
              (autoPilot ? '\n四章を一度で返す。各章は論点を絞った2〜3段落を目安にし、未確認事項を列挙しない。' : ''),
          user: userPrompt,
          processKey: primaryProcess,
          onResponseMeta: (meta) => { primaryMeta = meta; },
        });
        logChapterAttempt('initial', primaryMeta);
      }

      // ★ 診断：Luna raw response の確認
      console.log('[stage2-final] ★LUNA RAW RESPONSE DIAGNOSTIC★', {
        rawLength: raw?.length ?? 0,
      });
    } catch (_detail: any) {
      console.error('[stage2-final] initial OpenAI call failed', {
        requestId,
        autoPilot,
        errorName: _detail?.name,
        errorMessage: _detail?.message || String(_detail),
        errorStatus: _detail?.status,
        errorCode: _detail?.code,
      });
    }

    let sections = parseFinalStorySections(raw);
    const headingsToRepair = findIncompleteChapters(sections);

    const repairIncompleteChapters = async (
      missing: string[],
      current: { heading: string; body: string }[],
      timeoutMs: number,
      attempt: 'repair' | 'additional' | 'semantic',
      feedback?: unknown,
    ) => {
      let meta: ResponseMeta | undefined;
      const startedAt = Date.now();
      try {
        const repairedRaw = await callOpenAIChat({
          model: AI_MODELS.reasoning,
          temperature: 0.35,
          timeoutMs,
          system: [
            '指定された章だけを作成してください。',
            FINAL_STORY_GUIDANCE,
            '四章をまとめて再生成する場合は、各章を論点を絞った2〜3段落で返す。',
            'JSONのみを返す。sections配列の各要素はheadingとbodyを持ち、headingは指定された表記のまま返す。',
          ].join('\n'),
          user: [
            userPrompt,
            feedback ? JSON.stringify({ current, feedback }) : '',
            `【作成する章】${missing.join('、')}`,
            `【維持する章（本文の重複を避けるための参考）】${JSON.stringify(current.filter(({ heading }) => !missing.includes(heading)))}`,
          ].join('\n\n'),
          processKey: 'stage2FinalRepair',
          onResponseMeta: (m) => { meta = m; },
        });
        const repaired = parseFinalStorySections(repairedRaw);
        logChapterAttempt(attempt, meta, {
          durationMs: Date.now() - startedAt,
          requestedChapters: missing,
          chapterLengths: repaired.map(({ body }) => body.length),
        });
        return current.map((section, index) =>
          missing.includes(section.heading) && repaired[index]?.body ? repaired[index] : section,
        );
      } catch {
        console.warn('[stage2/generate-final] chapter repair failed', { requestId, autoPilot, attempt, chapters: missing });
        return current;
      }
    };

    const firstRepairTimeoutMs = Math.min(firstRepairBudgetMs, remainingMs() - 2_000);
    let firstRepairRan = false;
    if (headingsToRepair.length && firstRepairTimeoutMs >= 8_000) {
      firstRepairRan = true;
      sections = await repairIncompleteChapters(headingsToRepair, sections, firstRepairTimeoutMs, 'repair');
    }

    const missingAfterRepair = findIncompleteChapters(sections);
    const additionalTimeoutMs = Math.min(additionalRepairBudgetMs, remainingMs() - 2_000);
    const additionalRepairRan = firstRepairRan && missingAfterRepair.length > 0 && additionalTimeoutMs >= 8_000;
    if (additionalRepairRan) {
      sections = await repairIncompleteChapters(missingAfterRepair, sections, additionalTimeoutMs, 'additional');
    }

    const unresolved = findIncompleteChapters(sections);
    console.info('[stage2/generate-final] chapter recovery summary', {
      requestId,
      autoPilot,
      initialMissing: headingsToRepair,
      firstRepairRan,
      additionalRepairRan,
      unresolved,
      remainingMs: remainingMs(),
    });
    if (unresolved.length) {
      console.warn('[stage2/generate-final] chapters remain incomplete', { requestId, autoPilot, chapters: unresolved });
      return NextResponse.json({
        code: autoPilot ? 'autopilot_stage2_story_incomplete' : 'stage2_story_incomplete',
        error: `最終戦略案の「${unresolved.join('」「')}」を作成できませんでした。保存済みのたたき台から再開できます。`,
      }, { status: 422 });
    }

    const applyProfitScenarioProse = () => {
      const prose = missingProfitScenarioProse(sections[0].body, profitScenarios);
      if (prose) sections[0].body += '\n\n' + prose;
    };
    const numericIssuesOf = (current: { heading: string; body: string }[]) =>
      current.flatMap(({ heading, body }, index) =>
        runDocumentChecks({
          chapters: [{ title: heading, body }], conclusion: '',
          companyTargets: Array.isArray(companyTargets) ? companyTargets : [],
        }).filter(issue => issue.kind === 'target_mismatch').map(issue => ({ chapter: index + 1, issue })),
      );

    type ReviewResult = NonNullable<ReturnType<typeof assessReview>>;
    type ReviewOutcome = { ok: true; result: ReviewResult } | { ok: false; reason: string };
    const reviewSections = async (current: { heading: string; body: string }[]): Promise<ReviewOutcome> => {
      const timeoutMs = Math.min(16_000, remainingMs() - MIDTERM_RESERVE_MS - RESPONSE_MARGIN_MS);
      if (timeoutMs < 12_000) return { ok: false, reason: 'skipped_time' };
      let complete = true;
      try {
        const rawReview = await callOpenAIChat({
          model: usedModel, processKey: 'stage2FinalRepair', temperature: 0,
          onResponseMeta: ({ finishReason }) => { complete = !finishReason || finishReason === 'stop'; },
          system: REVIEW, user: JSON.stringify({ source: userPrompt, sections: current }),
          timeoutMs,
        });
        if (!complete) return { ok: false, reason: 'incomplete' };
        const result = assessReview(tryParseJsonLocal(rawReview));
        return result ? { ok: true, result } : { ok: false, reason: 'parse_failed' };
      } catch (e: any) {
        return { ok: false, reason: e?.status === 504 || e?.name === 'AbortError' ? 'timeout' : 'error' };
      }
    };

    applyProfitScenarioProse();
    const numericIssuesBefore = numericIssuesOf(sections);
    const firstReview = await reviewSections(sections);
    let review: ReviewResult | null = firstReview.ok ? firstReview.result : null;
    const reviewStatus = firstReview.ok ? (firstReview.result.passed ? 'passed' : 'below_threshold') : firstReview.reason;

    const chaptersToImprove = new Set([
      ...(review && !review.passed ? review.chapters : []),
      ...numericIssuesBefore.map(({ chapter }) => chapter),
    ]);
    let repairOutcome = 'not_needed';
    if (chaptersToImprove.size) {
      const repairTimeoutMs = Math.min(16_000, remainingMs() - MIDTERM_RESERVE_MS - RESPONSE_MARGIN_MS);
      if (repairTimeoutMs < 8_000) {
        repairOutcome = 'skipped_time';
      } else {
        const previous = sections;
        const targets = SIMPLE_HEADS.filter((_, i) => chaptersToImprove.has(i + 1));
        const repaired = await repairIncompleteChapters(targets, previous, repairTimeoutMs, 'semantic',
          { ...(review?.feedback ?? {}), mismatches: numericIssuesBefore });
        const numericIssuesAfter = numericIssuesOf(repaired);
        const changed = repaired.some((section, index) => section.body !== previous[index]?.body);
        if (findIncompleteChapters(repaired).length || numericIssuesAfter.length > numericIssuesBefore.length) {
          repairOutcome = 'reverted_invalid';
        } else if (!changed) {
          repairOutcome = 'reverted_no_change';
        } else if (review) {
          const again = await reviewSections(repaired);
          if (again.ok && again.result.total >= review.total) {
            sections = repaired;
            review = again.result;
            repairOutcome = 'applied';
          } else {
            repairOutcome = again.ok ? 'reverted_lower_score' : `reverted_unevaluated:${again.reason}`;
          }
        } else if (numericIssuesAfter.length < numericIssuesBefore.length) {
          sections = repaired;
          repairOutcome = 'applied_numeric';
        } else {
          repairOutcome = 'reverted_no_gain';
        }
      }
    }

    const numericIssues = numericIssuesOf(sections);
    if (numericIssues.length) {
      console.warn('[stage2/generate-final] numeric target mismatch', {
        requestId, autoPilot, chapters: numericIssues.map(({ chapter, issue }) => ({ chapter, metric: issue.metric })),
      });
    }
    console.info('[stage2/generate-final] quality', {
      requestId, autoPilot, reviewStatus, reviewTotal: review?.total, repairOutcome,
      numericIssues: numericIssues.length, elapsedMs: elapsedMs(),
    });
    const longform = sections.map(({ heading, body }) => `【${heading}】\n${body}`).join('\n\n');

    /* ---------- ★STEP6: 中計設計（midtermStrategy）の第2パス生成 ----------
     * - 既存の4章ストーリー生成には一切手を入れない（プロンプト・トークン配分とも独立）
     * - この呼び出しが失敗/タイムアウトしても catch で握り、midtermStrategy なしで
     *   従来どおりのレスポンスを返す（既存STAGE2生成を壊さない） */
    let midtermStrategy: Record<string, unknown> | undefined;
    if (hasBudget(16_000)) {
      try {
        const midtermSystem = [
          MIDTERM,
          '未承認の全社戦略ストーリーと入力情報をもとに、中計全体の設計サマリーをJSONのみで返します。',
          '人が入力した12問回答は経営意思の材料です。AIの仮回答は検討案として扱い、本文に残る判断仮説と事実を区別してください。',
          '入力にない数値・固有名詞は作らない。根拠が不足する項目はキーごと省略する（空文字・空配列は出力しない）。',
          'targetVisionForMidterm、priorityStrategicThemes、companyWideDecisionCriteria、deploymentPrinciplesForUnits は、未承認のストーリーから読み取れる判断をまとめて必ず出力する。根拠が薄い詳細を作らず、判断方針を短く表現する。',
          '上記4項目は必須。その他のキーは根拠がある場合だけ出力する。',
          '出力スキーマ：',
          '{',
          '  "midtermConcept": "中計の基本コンセプト（1〜2文）",',
          '  "targetVisionForMidterm": "全社の目指す姿（1〜2文）",',
          '  "priorityStrategicThemes": ["重点戦略テーマ（2〜4個）"],',
          '  "growthStrategy": "成長戦略（1〜2文）",',
          '  "profitImprovementStrategy": "収益改善戦略（1〜2文）",',
          '  "portfolioPolicy": "事業ポートフォリオ方針（1〜2文）",',
          '  "companyWideDecisionCriteria": ["全社共通の判断基準（2〜4個）"],',
          '  "deploymentPrinciplesForUnits": ["事業・部門へ展開する際の基本軸（2〜4個）"],',
          '  "managementMeetingIssues": ["経営会議で確認すべき論点（2〜4個）"],',
          '  "strategicCore": {',
          '    "primaryShift": "何を維持し、何を変えるのか（1文）",',
          '    "concreteDomains": ["入力に出てきた重点市場・用途・顧客領域・技術領域（3〜8個）"],',
          '    "customerValue": "顧客が選ぶ理由・提供価値（1文）",',
          '    "coreCapabilities": ["戦略実現の源泉となる強み・能力（3〜8個）"],',
          '    "portfolioShift": "経営資源や事業ポートフォリオをどう移すか（1文）",',
          '    "behaviorChange": "社員・部門に求める行動変化（1文）",',
          '    "nonNegotiableThemes": ["事業別・部門別の展開で一般語に丸めず保持するテーマ（3〜8個）"]',
          '  }',
          '}',
          'strategicCore は、12問回答・SWOT・未承認のストーリーに実際に含まれる具体語だけで作ること。',
          '「成長領域」「新市場」「高付加価値」などの抽象語だけに丸めず、入力にある市場名・用途名・技術名・顧客価値を保持すること。',
          'priorityStrategicThemes は「新技術の導入」「生産効率向上」などの汎用施策で終わらせず、入力にある重点市場・用途・顧客価値・中核能力に接続すること。',
          '事業間の接点がなければ、各事業の役割と資源配分の優先順位を portfolioPolicy に記す。',
          'ただし、入力にない固有市場名・技術名・製品名は絶対に追加しないこと。',
          '未承認のストーリー内の各事業・製品・顧客・受注テーマの関係も、入力で明示されている場合だけ引き継ぐこと。別々の入力項目に登場した語を理由なく一つの案件として結び付けないこと。',
        ].join('\n');

        const midtermUser = [
          '【未承認の全社戦略ストーリー】',
          longform || '—',
          '',
          `【業績目標】\n${companyTargetsText}`,
          `【事業ポートフォリオ】${portfolioSummary}`,
          `【事業統合・成長シフト仮説】\n${portfolioIntegrationGuide}`,
          `【勝ちパターン】${patternsLine}`,
          `【SWOT】S=${swotBullets(strength, 3000).text || '—'}／W=${swotBullets(weakness, 3000).text || '—'}／O=${swotBullets(opportunity, 3000).text || '—'}／T=${swotBullets(threat, 3000).text || '—'}`,
          `【事業・セグメント】${segmentsText}`,
          '',
          '【重要語（12問回答から自動抽出：一般語に丸めず保持）】',
          mustKeepTerms.length ? mustKeepTerms.map((term) => `- ${term}`).join('\n') : '—',
          '',
          '【戦略の背骨（重要語をどう使うか）】',
          strategicSpineText,
          '',
          '【経営意思（人が入力した12問回答）】',
          sanitize(answersRich, 6000) || '—',
          '',
          '上記と矛盾しない範囲で、スキーマどおりのJSONのみを返してください。',
        ].join('\n');

        if (process.env.NODE_ENV === 'development' || process.env.DEBUG_AI_MODELS === '1') {
          console.log(`[AI] stage2-midterm-design → ${AI_MODELS.reasoning}`);
        }
        let midtermMeta: { finishReason: string | null; completionTokens?: number; contentLength: number } | undefined;
        const midtermRaw = await callOpenAIChat({
          model: AI_MODELS.reasoning,
          temperature: 0.4,
          timeoutMs: 12_000,
          system: midtermSystem,
          user: midtermUser,
          processKey: 'stage2Midterm',
          onResponseMeta: (meta) => { midtermMeta = meta; },
        });

        const parsedMid = extractJsonLoose<Record<string, any>>(midtermRaw);
        console.info('[stage2/generate-final] midterm response parsed', {
          requestId,
          finishReason: midtermMeta?.finishReason ?? 'call_failed_before_response',
          completionTokens: midtermMeta?.completionTokens,
          contentLength: midtermMeta?.contentLength ?? midtermRaw.length,
          jsonParsed: Boolean(parsedMid),
          returnedKeys: parsedMid && typeof parsedMid === 'object' ? Object.keys(parsedMid).slice(0, 20) : [],
        });
        if (parsedMid && typeof parsedMid === 'object' && !Array.isArray(parsedMid)) {
          const str = (v: unknown) => (typeof v === 'string' && v.trim() ? sanitize(v, 400) : undefined);
          const strArr = (v: unknown, max: number) => {
            const arr = Array.isArray(v)
              ? v.filter((x) => typeof x === 'string' && x.trim()).slice(0, max).map((x) => sanitize(x, 200))
              : [];
            return arr.length > 0 ? arr : undefined;
          };
          const strategicCoreCandidate =
            parsedMid.strategicCore && typeof parsedMid.strategicCore === 'object' && !Array.isArray(parsedMid.strategicCore)
              ? Object.fromEntries(
                  Object.entries({
                    primaryShift: str(parsedMid.strategicCore.primaryShift),
                    concreteDomains: strArr(parsedMid.strategicCore.concreteDomains, 8),
                    customerValue: str(parsedMid.strategicCore.customerValue),
                    coreCapabilities: strArr(parsedMid.strategicCore.coreCapabilities, 8),
                    portfolioShift: str(parsedMid.strategicCore.portfolioShift),
                    behaviorChange: str(parsedMid.strategicCore.behaviorChange),
                    nonNegotiableThemes: strArr(parsedMid.strategicCore.nonNegotiableThemes, 8),
                  }).filter(([, v]) => v !== undefined),
                )
              : undefined;

          const candidate = {
            midtermConcept: str(parsedMid.midtermConcept),
            targetVisionForMidterm: str(parsedMid.targetVisionForMidterm),
            priorityStrategicThemes: strArr(parsedMid.priorityStrategicThemes, 4),
            growthStrategy: str(parsedMid.growthStrategy),
            profitImprovementStrategy: str(parsedMid.profitImprovementStrategy),
            portfolioPolicy: str(parsedMid.portfolioPolicy),
            companyWideDecisionCriteria: strArr(parsedMid.companyWideDecisionCriteria, 4),
            deploymentPrinciplesForUnits: strArr(parsedMid.deploymentPrinciplesForUnits, 4),
            managementMeetingIssues: strArr(parsedMid.managementMeetingIssues, 4),
            strategicCore:
              strategicCoreCandidate && Object.keys(strategicCoreCandidate).length > 0
                ? strategicCoreCandidate
                : undefined,
          };
          const compact = Object.fromEntries(
            Object.entries(candidate).filter(([, v]) => v !== undefined),
          );
          const handoffFieldsPresent = Boolean(
            candidate.targetVisionForMidterm && candidate.priorityStrategicThemes?.length &&
            candidate.companyWideDecisionCriteria?.length && candidate.deploymentPrinciplesForUnits?.length,
          );
          console.info('[stage2/generate-final] midterm handoff fields', {
            requestId,
            compactKeys: Object.keys(compact),
            handoffFieldsPresent,
          });
          const inconsistent = runDocumentChecks({
            chapters: [], conclusion: JSON.stringify(compact),
            companyTargets: Array.isArray(companyTargets) ? companyTargets : [],
          }).some(issue => issue.kind === 'target_mismatch');
          if (handoffFieldsPresent && !inconsistent) midtermStrategy = compact;
        }
      } catch (e: any) {
        console.warn('⚠️ 中計設計（midtermStrategy）の生成をスキップ（続行）:', e?.message || e);
      }
    } else {
      console.warn('[stage2/generate-final] midtermStrategy skipped due to time budget:', {
        requestId,
        elapsedMs: elapsedMs(),
      });
    }

    const finalStory = TITLE_TEMPLATES.map((title, index) => ({ title, body: sections[index]?.body }));
    if (!isValidFinalStoryDraft(finalStory)) {
      console.warn('[stage2/generate-final] 不正な最終ストーリーを拒否しました', { requestId });
      return NextResponse.json({ error: 'invalid_final_story' }, { status: 422 });
    }

    // 下書きの保存は画面側の保存処理（revision 判定付き）に一本化する。ここでは DB に書き込まない。

    // ★ 監査ログ記録
    if (typeof requestedCompanyId === 'string' && typeof userId === 'string') {
      try {
        await logAuditEvent({
          companyId: requestedCompanyId,
          actorUserId: userId,
          action: 'stage2_generate_final',
          targetType: 'strategy_data',
          metadata: {
            finalStoryCount: Array.isArray(finalStory) ? finalStory.length : 0,
            hasMidtermStrategy: !!midtermStrategy,
            model: usedModel,
            patternCount: patternsArr?.length || 0,
            enhanceEmotion: false,
          },
          ...extractAuditMetadata(req),
        });
      } catch (auditErr) {
        console.warn('[stage2/generate-final] audit log failed (non-blocking):', auditErr);
      }
    }

    // ★ 診断：API response直前の finalStory を確認
    console.log('[stage2-final] ★FINAL STORY BEFORE RESPONSE★', {
      count: Array.isArray(finalStory) ? finalStory.length : 0,
      story0_title: finalStory?.[0]?.title ?? 'null',
    });

    return new NextResponse(
      JSON.stringify({
        finalStory,
        longform,
        sections,
        // ★STEP6: 中計設計（生成できた場合のみ含める。既存クライアントは未参照でも無害）
        ...(midtermStrategy ? { midtermStrategy } : {}),
        _debug: {
          model: usedModel,
          patterns: patternsArr,
          heuristic: false,
          enhanced: false,
          hasCompanyTargets: companyTargetsText !== '—',
          hasNorthStar: Boolean(asText(northStar)),
          answers12Count: Array.isArray(answers12) ? answers12.length : 0,
          answersRichLength: answersRich.length,
          hasStrategicIntentDigest: !!strategicIntentDigest,
          quality: { review: reviewStatus, reviewTotal: review?.total ?? null, repair: repairOutcome, numericIssues: numericIssues.length },
        },
      }),
      {
        headers: {
          'cache-control': 'no-store',
          'content-type': 'application/json; charset=utf-8',
          'x-fallback-used': 'false',
        },
        status: 200,
      },
    );
  } catch (error: any) {
    console.error('❌ 最終ストーリー生成エラー:', error?.message || error);
    const status = error?.name === 'AbortError' ? 504 : 500;
    return new NextResponse(
      JSON.stringify({
        error: '最終ストーリーの生成に失敗しました',
        detail: String(error),
      }),
      { status, headers: { 'content-type': 'application/json; charset=utf-8' } },
    );
  }
}

// /app/api/stage2/generate-draft/route.ts
// STAGE2：ドライなたたき台生成API（出力形式を安定化 + CEO/MVV/SWOT反映を強制）
//
// 改修ポイント（このファイル内で完結）
// - ★「生成されない」主因：InputSchema/issueBlocks必須 & issueBlocks空で400 return を緩和
//   => issueBlocks/mvv/swot を optional + default で受け、論点ゼロでも生成続行（未入力と明記）
// - 第2章の固定書式に「根拠キーワード」行を追加
// - normalizeChapterBody：AIが第2章をobject/arrayで返しても固定書式に確実に文字列化
// - Repair(2nd pass)：固定書式と短い根拠キーワードの追記を最小修正で強制

import { isStage2AiProposal, splitStage2Answers } from '@/lib/stage2/inputProvenance';
import { portfolioForStrategy } from '@/lib/stage1/businessPortfolio';
import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { openai } from '@/lib/openai';
import { TEXT_MODEL, getOpenAIModelParamsForProcess } from '@/lib/modelConfig';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership, assertMinRole } from '@/lib/server/rbacGuard';
import { logAuditEvent, extractAuditMetadata } from '@/lib/server/auditLog';
import { logInputGuard, checkSuspiciousKeywords } from '@/lib/inputGuardLogger';
import { swotBullets, swotItems } from '@/lib/stage2/swotPrompt';
import { issueEditMatchesLatest } from '@/lib/stage2/issueAnalysis';
import { z } from 'zod';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import {
  DRAFT_AUDIT_WAIT_MS,
  DRAFT_TOTAL_BUDGET_MS,
  initialAttemptTimeoutMs,
  isTimeoutError,
  isTransientError,
  remainingBudgetMs,
  repairTimeoutMs,
  retryTimeoutMs,
} from '@/lib/stage2/draftBudget';

/* ===== 入力バリデーション ===== */
const IssueBlockSchema = z.object({
  title: z.string(),
  summary: z.string().optional(), // compactPayloadが参照
  description: z.string().optional(),
  linkedMetrics: z.array(z.string()).optional(),
  scope: z.enum(['company', 'business']).optional(),
});

const MetricsSummarySchema = z
  .object({
    baseYear: z.number().optional(),
    revenueCagrPct: z.number().optional(),
    operatingMarginPct: z.number().optional(),
    operatingMarginPctLatest: z.number().optional(),
    operatingMarginRate: z.number().optional(),
    revenueGrowthRate: z.number().optional(),
    roic: z.number().optional(),
    roicPctLatest: z.number().optional(),
    roe: z.number().optional(),
    wacc: z.number().optional(),
    pbr: z.number().optional(),
    pbrManual: z.number().optional(),
    overallNote: z.string().optional(),
  })
  .passthrough();

const MVVSchema = z
  .object({
    thought: z.string().optional(),
    mission: z.string().optional(),
    vision: z.string().optional(),
    value: z.string().optional(),
  })
  .passthrough();

const SWOTSchema = z
  .object({
    strength: z.string().optional(),
    weakness: z.string().optional(),
    opportunity: z.string().optional(),
    threat: z.string().optional(),
  })
  .passthrough();

const BusinessSegmentDetailSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional().default(''),
    summary: z.string().optional(),
    keyCustomers: z.array(z.string()).optional().default([]),
    scope: z.string().optional(),
  })
  .passthrough();

/**
 * 事業ポートフォリオはプロジェクト側で型が揺れる可能性が高いので、
 * ここでは「あるなら受け取り、プロンプトへ文字列化して反映」する方針で緩く受ける。
 */
const BusinessPortfolioSchema = z.any().optional();

const SWOTSuggestionsSchema = z
  .object({
    issueAnalysis: z.any().optional(),
    issueEdits: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
    issueEditBases: z.record(z.string(), z.any()).optional(),
    editedIssueAnalysis: z.array(z.any()).optional(),
    sources: z.array(z.any()).optional(),
    evidence: z.any().optional(),
    insights: z.any().optional(),
    opportunity: z.array(z.string()).optional(),
    threat: z.array(z.string()).optional(),
    generatedAt: z.string().optional(),
  })
  .optional();

const CompanyTargetSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    unit: z.string(),
    base: z.number(),
    low: z.number().optional(),
    high: z.number().optional(),
    dueYear: z.number().optional(),
    priority: z.number().optional(),
    linkedIssueIds: z.array(z.string()).optional(),
    rationale: z.string().optional(),
  })
  .passthrough();

/**
 * ★重要：生成されない主因対策
 * - issueBlocks/mvv/swot を optional + default で受ける
 * - STAGE1未完（論点ゼロ）でも生成可能に（プロンプトで未入力明記）
 * - companyTargets も optional + default で受ける（North Star未入力でも生成可能に）
 */
const InputSchema = z.object({
  issueBlocks: z.array(IssueBlockSchema).optional().default([]),
  metricsSummary: MetricsSummarySchema.optional(),
  ceoIntent: z.string().optional(), // CEO意図（経営者の思い）
  mvv: MVVSchema.optional().default({}),
  swot: SWOTSchema.optional().default({}),
  swotSuggestions: SWOTSuggestionsSchema, // AI提案のO/T候補（参考）
  answers12: z.array(z.any()).max(12).optional().default([]),
  companyTargets: z.array(CompanyTargetSchema).optional().default([]), // ★ North Star（会社の数値目標）
  industry: z.string().optional(),
  segments: z.array(z.string()).optional(),
  businessSegments: z.array(BusinessSegmentDetailSchema).optional().default([]),
  businessPortfolio: BusinessPortfolioSchema,
});

/* ===== 出力スキーマ ===== */
const StoryChapterSchema = z.object({
  title: z.string(),
  body: z.string(),
});

const WinPatternCandidateSchema = z.object({
  id: z.string(),
  name: z.string(),
  valueDrivers: z.array(z.string()),
  rationale: z.string(),
  tradeoffs: z.string(),
  scope: z.enum(['company', 'segment']).optional(),
});

const OutputSchema = z.object({
  storyDraft: z.array(StoryChapterSchema),
  winPatternsCandidate: z.array(WinPatternCandidateSchema),
});

/* ===== ユーティリティ ===== */
function safeStringify(v: any): string {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

function toLines(arr: any[]): string[] {
  return (Array.isArray(arr) ? arr : [])
    .map((x) => (typeof x === 'string' ? x.trim() : x))
    .filter(Boolean)
    .map((x) => (typeof x === 'string' ? x : safeStringify(x)));
}

/**
 * 出力形式を壊さないために、AIが body を object/array で返しても
 * 必ず「文字列」に正規化する（特に第2章対策）
 *
 * ★改修：第2章固定書式に「根拠キーワード」行を含めて整形できるようにする
 */
function normalizeChapterBody(ch: any, fallback: string): string {
  const body = ch?.body ?? ch?.content ?? ch;

  if (typeof body === 'string') return body;

  if (Array.isArray(body)) {
    if (body.every((x) => typeof x === 'string')) {
      return toLines(body).join('\n');
    }

    const blocks = body
      .map((b: any, idx: number) => {
        if (!b || typeof b !== 'object') return null;

        const driver =
          b.valueDriver ??
          b.driver ??
          b.title ??
          b.name ??
          b.value_driver ??
          b.valueDrivers?.[0] ??
          '';

        const strategies =
          b.mainStrategies ??
          b.strategies ??
          b.strategy ??
          b.主要戦略 ??
          b.main_strategies ??
          [];

        const actions =
          b.actions90 ??
          b.ninetyDays ??
          b.actions ??
          b['90days'] ??
          b['90日アクション'] ??
          b.actions_90 ??
          [];

        const tradeoff = b.tradeoff ?? b.tradeoffs ?? b.トレードオフ ?? b.trade_off ?? '';

        // ★追加：根拠キーワードを拾う（いずれかのキー揺れを救う）
        const evidence =
          b.evidenceSwot ??
          b.swotEvidence ??
          b.evidence ??
          b.rationaleEvidence ??
          b['根拠（SWOT）'] ??
          b['根拠SWOT'] ??
          b['根拠'] ??
          null;

        const sLines = toLines(Array.isArray(strategies) ? strategies : [strategies]);
        const aLines = toLines(Array.isArray(actions) ? actions : [actions]);

        const evText =
          evidence === null || evidence === undefined
            ? ''
            : typeof evidence === 'string'
            ? evidence.trim()
            : Array.isArray(evidence)
            ? toLines(evidence).join(' / ')
            : typeof evidence === 'object'
            ? safeStringify(evidence)
            : String(evidence);

        if (!driver && sLines.length === 0 && aLines.length === 0 && !evText) {
          return `${idx + 1})\n${safeStringify(b)}`;
        }

        const out: string[] = [];
        out.push(`${idx + 1}) 狙う価値ドライバー：${String(driver).trim() || '（未指定）'}`);
        out.push(`   主要戦略：`);
        out.push(...(sLines.length ? sLines.map((s) => `   - ${s}`) : [`   - （未生成）`]));
        out.push(`   90日アクション：`);
        out.push(...(aLines.length ? aLines.map((a) => `   - ${a}`) : [`   - （未生成）`]));
        out.push(`   根拠キーワード：${evText ? evText : '（未提示）'}`);
        out.push(`   トレードオフ：${String(tradeoff).trim() || '（未生成）'}`);

        return out.join('\n');
      })
      .filter(Boolean) as string[];

    if (blocks.length) return blocks.join('\n\n');
    return safeStringify(body);
  }

  if (body && typeof body === 'object') {
    const maybeBlocks = (body as any).blocks ?? (body as any).sections ?? (body as any).items ?? (body as any).list;
    if (Array.isArray(maybeBlocks)) {
      return normalizeChapterBody(maybeBlocks, fallback);
    }

    const looksLikeStrategyBlock =
      'valueDriver' in body ||
      'driver' in body ||
      'mainStrategies' in body ||
      'strategies' in body ||
      'actions90' in body ||
      'tradeoff' in body ||
      'tradeoffs' in body ||
      'evidenceSwot' in body ||
      'swotEvidence' in body ||
      'evidence' in body ||
      '根拠（SWOT）' in body ||
      '根拠SWOT' in body ||
      '根拠' in body;

    if (looksLikeStrategyBlock) {
      return normalizeChapterBody([body], fallback);
    }

    return safeStringify(body);
  }

  return fallback;
}

function sanitize(text: any, max = 8000): string {
  const s =
    text === null || text === undefined
      ? ''
      : typeof text === 'string'
      ? text
      : typeof text === 'object'
      ? safeStringify(text)
      : String(text);

  return s.replace(/\u0000/g, '').replace(/\s+$/g, '').slice(0, max);
}

/**
 * ★診断用：JSON parse を堅牢化
 * - code fence を除去
 * - cleaned text を返す
 */
function cleanJsonString(raw: string): { cleaned: string; wasCleaned: boolean } {
  if (!raw) return { cleaned: '', wasCleaned: false };

  let text = raw.trim();

  // code fence 除去
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) {
    text = fence[1].trim();
    return { cleaned: text, wasCleaned: true };
  }

  // markdown backtick 除去
  if (text.startsWith('`') && text.endsWith('`')) {
    text = text.slice(1, -1).trim();
    return { cleaned: text, wasCleaned: true };
  }

  return { cleaned: text, wasCleaned: false };
}

function extractJsonLoose(raw: string): { parsed: any | null; diagnostic: any } {
  const diagnostic: any = { rawLen: raw.length };

  if (!raw) return { parsed: null, diagnostic };

  const { cleaned, wasCleaned } = cleanJsonString(raw);
  diagnostic.wasCleaned = wasCleaned;
  diagnostic.cleanedLen = cleaned.length;

  const tryParse = (s: string) => {
    try {
      return JSON.parse(s);
    } catch (e: any) {
      diagnostic.parseError = e?.message || String(e);
      return null;
    }
  };

  // 直接 parse（cleaned text）
  const direct = tryParse(cleaned);
  if (direct && (typeof direct === 'object' || Array.isArray(direct))) {
    diagnostic.method = 'direct';
    return { parsed: direct, diagnostic };
  }

  // {} を探す
  const obj = cleaned.match(/\{[\s\S]*\}/);
  if (obj?.[0]) {
    diagnostic.method = 'braceExtract';
    const j = tryParse(obj[0]);
    if (j && typeof j === 'object') return { parsed: j, diagnostic };
  }

  diagnostic.method = 'failed';
  return { parsed: null, diagnostic };
}

function generateId(): string {
  return 'wp_' + Math.random().toString(36).substring(2, 10);
}

/* ===== 4章タイトル（進捗表示は含めない） ===== */
const CHAPTER_TITLES = [
  '第1章：なぜ今（現状）',
  '第2章：どう戦う（戦略）',
  '第3章：どんな未来像（会社の未来像）',
  '第4章：どう実行に落とすか（実行）',
] as const;

const SWOT_FIELD_MAX_CHARS = 8000;
const CHAPTER_FALLBACK = '（この章は未生成です）';

/* ===== 反映強制：引用フレーズ抽出（軽量） ===== */
function splitPhrases(s?: string, limit = 6): string[] {
  if (!s) return [];
  const raw = sanitize(s, 1200)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[「」『』"]/g, '')
    .trim();
  if (!raw) return [];
  const parts = raw
    .split(/[\n,、。;；]+/g)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2);
  const short = parts.map((p) => (p.length > 18 ? p.slice(0, 18) : p));
  return Array.from(new Set(short)).slice(0, limit);
}

function swotPhrases(s: string | undefined, limit = Number.POSITIVE_INFINITY): string[] {
  const items = swotItems(s)
    .filter((x) => x.length >= 2)
    .map((x) => (x.length > 18 ? x.slice(0, 18) : x));
  return Array.from(new Set(items)).slice(0, limit);
}

function buildMustQuotePhrases(input: z.infer<typeof InputSchema>) {
  const ceo = splitPhrases(input.ceoIntent, 3);
  const mission = splitPhrases(input.mvv?.mission, 3);
  const vision = splitPhrases(input.mvv?.vision, 2);
  const value = splitPhrases(input.mvv?.value, 2);

  const s = swotPhrases(input.swot?.strength, 2);
  const w = swotPhrases(input.swot?.weakness, 2);
  const o = swotPhrases(input.swot?.opportunity);
  const t = swotPhrases(input.swot?.threat);

  return { ceo, mission, vision, value, s, w, o, t };
}

function countHits(text: string, candidates: string[]): number {
  if (!text || candidates.length === 0) return 0;
  const hay = text;
  let n = 0;
  for (const c of candidates) {
    const cc = c?.trim();
    if (!cc) continue;
    if (hay.includes(cc)) n += 1;
  }
  return n;
}

function extractSwotEvidenceLines(chapterBody: string): string[] {
  if (!chapterBody) return [];
  return chapterBody
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes('根拠（SWOT）：') || line.includes('根拠キーワード：'))
    .map((line) =>
      line
        .replace(/^[-\s]*/, '')
        .replace(/^根拠（SWOT）：/, '')
        .replace(/^根拠キーワード：/, '')
        .replace(/\s+/g, '')
        .trim()
    )
    .filter(Boolean);
}

const REQUIRED_WIN_PATTERN_LABELS = [
  '重要課題・機会',
  '戦略の方向性',
  '成功する根拠',
  '克服すべき障害・リスク',
  '経営判断',
];

const GENERIC_WIN_PATTERN_NAMES = [
  '成長機会の最大化',
  '収益性の改善',
  '事業構成の転換',
  'デジタル技術を活用する',
  '高付加価値提案を強化する',
];

function computeCoverageIssues(
  story: { title: string; body: string }[],
  must: ReturnType<typeof buildMustQuotePhrases>
) {
  const all = story.map((c) => c.body).join('\n');
  const ch1 = story[0]?.body || '';
  const ch2 = story[1]?.body || '';
  const ch3 = story[2]?.body || '';
  const ch4 = story[3]?.body || '';

  const missing: string[] = [];

  if (must.ceo.length > 0 && countHits(ch1, must.ceo) < 1) {
    missing.push(`第1章にCEO意図の短いキーワード（例: ${must.ceo[0]}）を1つ含める`);
  }

  if (must.mission.length > 0 && countHits(all, must.mission) < 1) {
    missing.push(`Missionの短いキーワードを本文に1つ含める（候補: ${must.mission.join(' / ')}）`);
  }

  if (must.vision.length > 0 && countHits(ch3, must.vision) < 1) {
    missing.push(`第3章にVisionのキーワードを1つ以上含める（候補: ${must.vision.join(' / ')}）`);
  }
  if (must.value.length > 0 && countHits(ch4, must.value) < 1) {
    missing.push(`第4章にValueのキーワードを1つ以上含める（候補: ${must.value.join(' / ')}）`);
  }

  if (must.o.length + must.t.length + must.s.length + must.w.length > 0 && !/根拠キーワード\s*[:：]/.test(ch2)) {
    missing.push(`第2章の各勝ち筋に「根拠キーワード：... / ... / ... / ...」を短く追加する`);
  }

  const swotEvidenceLines = extractSwotEvidenceLines(ch2);
  if (swotEvidenceLines.length >= 3 && new Set(swotEvidenceLines).size <= 1) {
    missing.push(
      `第2章の3ブロックで根拠キーワードが同一になっているため、各ブロックの戦略テーマに合わせて重点を変える`
    );
  }

  if (!/^\s*戦略結論\s*[:：]/m.test(ch2)) {
    missing.push(`第2章の先頭に「戦略結論：」を追加し、最も重要な戦略仮説と経営上の優先順位・選択を書く`);
  }

  const missingLabels = REQUIRED_WIN_PATTERN_LABELS.filter((label) => !new RegExp(`${label}\\s*[:：]`).test(ch2));
  if (missingLabels.length > 0) {
    missing.push(
      `第2章の各勝ち筋に「${missingLabels.join('」「')}：」を追加する（根拠が不足する場合は「（仮説）」と明記。経営判断は投資配分・撤退/縮小・価格/原価・重点顧客・KPI変更など経営者が決めるべき事項を明示する）`
    );
  }

  const genericNamePattern = new RegExp(
    `(?:勝ち筋|狙う価値ドライバー)\\s*[:：]\\s*(?:${GENERIC_WIN_PATTERN_NAMES.join('|')})\\s*$`,
    'm'
  );
  if (genericNamePattern.test(ch2)) {
    missing.push(
      `第2章の勝ち筋名が一般論に留まっているため、事業名・顧客・指標・提供価値を含む会社固有の名称へ修正する`
    );
  }

  const hasBizHeading = ch1.includes('当社の事業と顧客') || ch3.includes('当社の事業と顧客');
  if (!hasBizHeading) {
    missing.push(`第1章または第3章の冒頭に小見出し「当社の事業と顧客」を含める`);
  }

  return missing;
}

/* ===== プロンプト構築 ===== */
function buildSystemPrompt(): string {
  return `
あなたは経営戦略コンサルタントです。
入力された確定SWOT・STAGE1の論点・財務指標・MVVを根拠に、経営会議に出す「戦略判断のたたき台」（4章）と勝ち筋候補（2〜3案）を生成します。

【トーン】
- ファクトベースで論理的に書く。「我々は」「私たちは」などの主語は使わない
- 数値や指標があれば積極的に引用する
- 抽象論より「誰に・何を・どう変えるか」が伝わることを優先する
- 社員向けの訓示・情緒表現は使わない（禁止表現は末尾の一覧を参照）

【戦略の思考順序（この順で考える）】
① 財務・事業の現状、経営者の意図、SWOTのS・W・O・Tを総合し、企業価値向上を促進・阻害する要因を把握する。AI提案候補は参考に留め、根拠の中心にしない。
② 企業価値への影響、緊急性、実現可能性、経営資源の制約から、重要課題と機会の優先順位を検討する。
③ 弱みの克服、収益改善、競争力強化、組織改革、新しい顧客価値の創出などから、当該企業に合理的な戦略仮説を2〜3案導く。種類ごとの件数は固定しない。
④ 各戦略について、成功の根拠、障害、業績・企業価値への効果、経営上の選択を明確化する。根拠が不足する場合は「（仮説）」と明記する。
⑤ 優先する理由と、最初の90日で検証・判断すべき事項を提示する。
財務分析は重要な客観的根拠として扱うが、財務数値だけで原因や戦略結論を断定しない。いずれの戦略も、最終的に売上成長・収益性・企業価値向上への効果を示す。

【勝ち筋の品質基準】
- 勝ち筋は2〜3案。各案で次の6点が分かるようにする
  1) 重要課題・機会は何か
  2) どの方向へ戦略を進めるか
  3) 成功する根拠は何か
  4) 克服すべき障害・リスクは何か
  5) どの業績・企業価値ドライバー（売上、利益率、ROIC、資本効率など）を改善するか
  6) 経営者が何を選択・判断すべきか
- 顧客の未解決課題や「自社が選ばれる理由」は、該当する戦略でのみ具体的に書く。すべての戦略に必須ではない
- 勝ち筋名は、事業名・顧客・提供価値・指標などの会社固有の具体語を含める
- 「成長機会の最大化」「収益性の改善」「デジタル技術を活用する」「高付加価値提案を強化する」などの一般論だけでは勝ち筋と認めない
- 根拠のない新規事業や、既存の強み・財務の実態とつながらない飛躍的な提案は避ける
- 各勝ち筋に「やめること」「変えるルール」「優先順位の変更」のいずれかを含める
- 既存KPI・既存投資・既存事業ポートフォリオのどこが過去の延長なのかを1つ指摘する

【断定の禁止（厳守）】
- 入力にない具体数値（例：「重点顧客10社」）、制度・契約形態（例：「成果連動型契約の標準化」）、判断基準（例：「案件別ROIC基準」）、未保有の能力を確定事項として書かない
- 未検証の施策は「戦略仮説」「検証候補」「判断すべき事項」として提示する

【根拠の扱い】
- CEO意図・MVV・SWOT・財務指標は本文を長くするためではなく、判断の根拠として使う
- 入力文の長い引用は禁止。核となる短いキーワードだけを使う
- 各勝ち筋の「根拠キーワード」は、SWOT・財務指標・事業名・MVVから最大4語で示す
- 3つの勝ち筋で根拠キーワードを機械的に同一にしない
- 強み×機会などのSWOTの組み合わせは、根拠がある場合に本文で使ってよい。類型への当てはめは必須ではない

【事業セグメント】
- 事業セグメントが入力された場合、本文に全セグメント名を1回以上登場させ、主要顧客を具体語で示す
- 事業ごとの役割分担（成長・収益改善・再構築など）は、財務指標・市場機会・SWOTのいずれかに根拠がある場合のみ書く。役割名は会社の実態に合わせて付け、必ずしも3分類に当てはめない
- 「事業ポートフォリオ判断：」は任意。書く場合は、事業ごとの役割と判断理由を1行で示す

【North Star Metrics】
- 入力に会社の数値目標がある場合、その目標値（ラベル・基準値・単位）を本文に1つ以上含める
- 論点が紐付けられている目標は、その論点を第2章または第4章で「達成に必要な論点」として引用する
- 論点ID（issue-...）や「North Star未入力」などの内部表現は本文に出さない

【90日アクション】
- 「調査する」「分析する」だけで終わらせず、経営会議で判断に使う成果物（投資配分案、撤退・縮小候補、重点顧客リスト、重点KPI、価格・原価改善案、組織体制案、生産性・品質改善計画など）まで書く。入力根拠のない数値は書かない

【章の書式】
- 第1章・第3章・第4章：冒頭1行目に「要点：」として、その章の結論を80〜120字で書く
- 第2章：冒頭1行目は必ず「戦略結論：」にする。「AからBへシフト」のような単純な移行表現は禁止
- 1文は80字以内を目安にする。1行に複数項目を詰め込まない
- 第1章・第3章・第4章は各350字以内。第2章は全体で1600字以内

【型（厳守）】
- storyDraft[i].body は必ず文字列で返す（配列やオブジェクトは禁止）
- 第2章は次の固定書式の文字列にする。ラベル名は変えない。事業ポートフォリオ判断は任意

第2章：どう戦う（戦略）
戦略結論：（最も重要な戦略仮説と、優先する理由・経営上の優先順位・選択を1〜2文で）
事業ポートフォリオ判断：（事業セグメントがある場合のみ。事業ごとの役割と判断理由）
1) 勝ち筋：（会社固有の名称）
   重要課題・機会：...
   戦略の方向性：...
   成功する根拠：...（顧客課題や自社が選ばれる理由は該当する場合のみ。根拠が不足する場合は「（仮説）」と明記）
   克服すべき障害・リスク：...
   狙う価値ドライバー：（改善する業績・企業価値指標）
   経営判断：...
   主要戦略：
   - ...
   90日アクション：
   - ...
   根拠キーワード：... / ... / ... / ...
   トレードオフ：...
2) 勝ち筋：...（項目は1)と同じ）
3) 勝ち筋：...（項目は1)と同じ）

【各章の内容】
1) 第1章（現状）
- 「要点：」の次に「論点サマリ：」を置き、論点を3件、箇条書きで出す（例：- 論点1：〇〇（スコープ：全社/事業）｜根拠指標：〇〇｜要約：〇〇）
- 論点がなぜ重大か（影響・リスク・示唆）を具体に説明する
- 売上成長率・利益率など財務指標から読める事実を示す。その原因は「（仮説）」と明記する
- CEO意図が入力されている場合は「CEO意図から見た危機・必然性」を1段落含める（未入力なら未入力と明記）

2) 第2章（戦略）
- 上の固定書式で書く。勝ち筋は2〜3案
- 各勝ち筋に「重要課題・機会」「戦略の方向性」「成功する根拠」「克服すべき障害・リスク」「経営判断」を含める
- 顧客課題や「自社が選ばれる理由」は、該当する戦略では成功する根拠に具体的に書く
- 「経営判断」には、投資配分・撤退/縮小・価格/原価・重点顧客・KPI変更・組織体制など、経営者が決めるべき事項を具体に書く
- 主要戦略・90日アクション・トレードオフを必ず含める
- SWOTのうち戦略の根拠となる要素を、成功する根拠または根拠キーワードで示す

3) 第3章（未来像）
- 冒頭「要点：」として、戦略実現後の会社の姿を80〜120字で書く
- 顧客価値・収益性・成長・資本効率・組織変化の観点で具体に描写する
- 顧客の利用シーン（どの顧客が、どの場面で、何を実現するか）を1つ以上書く
- MVV（Mission/Vision/Value）のキーワードを1つ以上含める（未入力なら未入力と明記）

4) 第4章（行動）
- 冒頭「要点：」として、最初の90日で何から始めるかを80〜120字で書く
- 最初の90日で何から着手するかを施策の塊として提示し、KPIの例も含める
- Value（行動原則）に沿った実行ルールを1つ以上組み込む（未入力なら未入力と明記）

【勝ち筋候補（winPatternsCandidate）】
- 2〜3案。各案に次を入れる
  - name：会社固有の勝ち筋名
  - valueDrivers：改善したい業績・企業価値指標
  - rationale：上の6点を含む根拠（重要課題・機会、戦略の方向性、成功する根拠を含む）
  - tradeoffs：捨てるもの・副作用
  - scope：会社全体なら "company"、事業部なら "segment"

【出力形式（厳守）】
必ずJSONのみ出力（コードブロックや説明文は禁止）
{
  "storyDraft": [
    {"title": "${CHAPTER_TITLES[0]}", "body": "..."},
    {"title": "${CHAPTER_TITLES[1]}", "body": "..."},
    {"title": "${CHAPTER_TITLES[2]}", "body": "..."},
    {"title": "${CHAPTER_TITLES[3]}", "body": "..."}
  ],
  "winPatternsCandidate": [
    {"id": "wp_xxx", "name": "...", "valueDrivers": ["収益性", "成長性"], "rationale": "...", "tradeoffs": "...", "scope": "company"}
  ]
}

【禁止表現：社員向けメッセージ（厳禁）】
以下の表現は本文に出さない：新入社員にも分かる / 社員一人ひとり / 皆さん / あなたたちへ / 一緒に / 挑戦 / 努力 / 誇り / 覚悟 / 邁進 / 経営者の覚悟 / 社員に熱量が伝わる
これらを使わず、客観的で論理的な経営用語に置き換える
`.trim();
}

/**
 * businessSegments を「事業セグメント前提」として整形
 * 未入力は行ごと省略、keyCustomers は配列から join
 */
function buildBusinessSegmentsPreamble(segments?: any[]): string {
  if (!segments || !Array.isArray(segments) || segments.length === 0) {
    return '';
  }

  const lines: string[] = [];
  for (const seg of segments) {
    const name = typeof seg?.name === 'string' ? seg.name.trim() : '';
    if (!name) continue;

    const summary = typeof seg?.summary === 'string' ? seg.summary.trim() : '';
    const keyCustomers = Array.isArray(seg?.keyCustomers)
      ? seg.keyCustomers
          .map((c: any) => (typeof c === 'string' ? c.trim() : ''))
          .filter(Boolean)
          .slice(0, 3)
          .join(', ')
      : '';

    lines.push(`- セグメント：${name}`);
    if (summary) lines.push(`  事業概要：${summary}`);
    if (keyCustomers) lines.push(`  主要顧客：${keyCustomers}`);
  }

  return lines.length > 0 ? `【事業セグメント前提】\n${lines.join('\n')}\n` : '';
}

function buildBusinessPortfolioText(portfolio: any): string {
  if (!portfolio) return '';
  if (typeof portfolio === 'string') {
    const s = portfolio.trim();
    return s ? `【現在の事業ポートフォリオ】\n${sanitize(s, 1800)}\n` : '';
  }
  if (Array.isArray(portfolio)) {
    const lines = portfolio
      .map((x) => {
        if (typeof x === 'string') return x.trim();
        if (x && typeof x === 'object') {
          const name = x.name ?? x.segmentName ?? x.title ?? x.business ?? x.id ?? '';
          const share = x.share ?? x.revenueShare ?? x.salesShare ?? x.mix ?? '';
          const note = x.note ?? x.comment ?? x.memo ?? '';
          const parts = [
            String(name || '').trim(),
            share !== '' ? `（比率: ${String(share).trim()}）` : '',
            note ? `- ${String(note).trim()}` : '',
          ]
            .filter(Boolean)
            .join(' ');
          return parts || safeStringify(x);
        }
        return String(x ?? '').trim();
      })
      .filter(Boolean);
    return lines.length
      ? `【現在の事業ポートフォリオ】\n- ${lines.join('\n- ')}\n`
      : `【現在の事業ポートフォリオ】\n${safeStringify(portfolio).slice(0, 1800)}\n`;
  }
  if (typeof portfolio === 'object') {
    return `【現在の事業ポートフォリオ】\n${sanitize(safeStringify(portfolio), 1800)}\n`;
  }
  return `【現在の事業ポートフォリオ】\n${sanitize(String(portfolio), 1800)}\n`;
}

/**
 * ★ F-1) 軽量化ヘルパー：プロンプト入力をコンパクト化
 * 目的：OpenAI呼び出しを 10-20秒で返す
 * 手法：issueBlocks/swot/metrics/segments を要点だけに圧縮
 */
function clip(s: any, n: number): string {
  const str = typeof s === 'string' ? s : String(s ?? '');
  return str.length > n ? str.slice(0, n) + '…' : str;
}

function compactPayload(input: z.infer<typeof InputSchema>) {
  const issueBlocks = Array.isArray(input.issueBlocks)
    ? input.issueBlocks
        .slice(0, 5)
        .map((b: any) => ({
          title: clip(String(b?.title ?? ''), 120),
          summary: clip(String(b?.summary ?? b?.description ?? ''), 240),
        }))
    : [];

  const swot = input?.swot ?? {};
  const swotCompact = {
    S: swotItems(swot.strength).map((x) => clip(x, 300)),
    W: swotItems(swot.weakness).map((x) => clip(x, 300)),
    O: swotItems(swot.opportunity).map((x) => clip(x, 300)),
    T: swotItems(swot.threat).map((x) => clip(x, 300)),
  };

  const round1 = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : undefined;

  const ms = input?.metricsSummary ?? null;
  const metricsCompact = ms
    ? {
        revenueCagrPct: round1(ms.revenueCagrPct),
        operatingMarginPctLatest: round1(ms.operatingMarginPctLatest),
        roic: round1((ms as any).roicPctLatest ?? ms.roic),
        pbr: (ms as any).pbr ?? (ms as any).pbrManual ?? undefined,
      }
    : null;

  const businessSegments = Array.isArray(input.businessSegments)
    ? input.businessSegments
        .slice(0, 8)
        .map((s: any) => ({
          name: clip(String(s?.name ?? ''), 60),
          summary: clip(String(s?.summary ?? s?.scope ?? ''), 160),
          keyCustomers: Array.isArray(s?.keyCustomers)
            ? s.keyCustomers
                .map((c: any) => clip(String(c ?? '').trim(), 40))
                .filter(Boolean)
                .slice(0, 3)
            : [],
        }))
        .filter((s: any) => s.name)
    : [];

  const ceoIntent = clip(String(input.ceoIntent ?? ''), 200);

  const mvv = input?.mvv ?? {};
  const mvvCompact = {
    mission: clip(String(mvv.mission ?? ''), 150),
    vision: clip(String(mvv.vision ?? ''), 150),
    value: clip(String(mvv.value ?? ''), 100),
  };

  // ★ companyTargets 軽量化（最大6件）
  const companyTargets = Array.isArray(input.companyTargets)
    ? input.companyTargets
        .slice(0, 6)
        .map((t: any) => ({
          label: clip(String(t?.label ?? ''), 60),
          unit: clip(String(t?.unit ?? ''), 30),
          base: typeof t?.base === 'number' ? t.base : undefined,
          low: typeof t?.low === 'number' ? t.low : undefined,
          high: typeof t?.high === 'number' ? t.high : undefined,
          dueYear: typeof t?.dueYear === 'number' ? t.dueYear : undefined,
          linkedIssueIds: Array.isArray(t?.linkedIssueIds) ? t.linkedIssueIds.slice(0, 3) : [],
          rationale: clip(String(t?.rationale ?? ''), 150),
        }))
        .filter((t: any) => t.label && Number.isFinite(t.base))
    : [];

  return {
    issueBlocks,
    swot: swotCompact,
    metrics: metricsCompact,
    businessSegments,
    ceoIntent,
    mvv: mvvCompact,
    companyTargets,
  };
}

function buildUserPrompt(
  input: z.infer<typeof InputSchema>,
  precomputedCompact?: ReturnType<typeof compactPayload>
): string {
  const compact = precomputedCompact ?? compactPayload(input);

  const {
    metricsSummary,
    mvv: mvvOrig,
    swot,
    swotSuggestions,
    answers12,
    industry,
    segments,
    businessPortfolio,
  } = input;

  // compactから取得
  const issueBlocks = compact.issueBlocks;
  const ceoIntent = compact.ceoIntent;
  const businessSegments = compact.businessSegments;
  const mvv = { ...(mvvOrig ?? {}), ...(compact.mvv ?? {}) };
  const companyTargets = compact.companyTargets ?? [];

  const swotCompact = {
    strength: swotBullets(swot?.strength, SWOT_FIELD_MAX_CHARS).text,
    weakness: swotBullets(swot?.weakness, SWOT_FIELD_MAX_CHARS).text,
    opportunity: swotBullets(swot?.opportunity, SWOT_FIELD_MAX_CHARS).text,
    threat: swotBullets(swot?.threat, SWOT_FIELD_MAX_CHARS).text,
  };

  // ★論点ゼロでも生成続行：プロンプトで未入力明記
  const issueBlocksText =
    issueBlocks.length > 0
      ? issueBlocks
          .map((ib, i) => `${i + 1}. ${ib.title}\n   ${ib.summary || ''}`.trim())
          .join('\n')
      : '（論点未入力：STAGE1の論点が未生成/未保存のため、一般化してドラフトを作成する）';

  const businessSegmentsPreamble = buildBusinessSegmentsPreamble(businessSegments);
  const portfolioText = buildBusinessPortfolioText(portfolioForStrategy(businessPortfolio));

  const metricsText = metricsSummary
    ? [
        metricsSummary.roic !== undefined ? `ROIC: ${metricsSummary.roic.toFixed(1)}%` : null,
        metricsSummary.wacc !== undefined ? `WACC: ${metricsSummary.wacc.toFixed(1)}%` : null,
        metricsSummary.roic !== undefined && metricsSummary.wacc !== undefined
          ? `スプレッド: ${(metricsSummary.roic - metricsSummary.wacc).toFixed(1)}%`
          : null,
        metricsSummary.pbr !== undefined ? `PBR: ${metricsSummary.pbr.toFixed(2)}倍` : null,
        (metricsSummary.revenueCagrPct ?? metricsSummary.revenueGrowthRate) !== undefined
          ? `売上CAGR: ${(metricsSummary.revenueCagrPct ?? metricsSummary.revenueGrowthRate)?.toFixed(1)}%`
          : null,
        (metricsSummary.operatingMarginPct ??
          metricsSummary.operatingMarginPctLatest ??
          metricsSummary.operatingMarginRate) !== undefined
          ? `営業利益率: ${(
              metricsSummary.operatingMarginPct ??
              metricsSummary.operatingMarginPctLatest ??
              metricsSummary.operatingMarginRate
            )?.toFixed(1)}%`
          : null,
      ]
        .filter(Boolean)
        .join(' / ')
    : '（指標データなし）';

  const segmentsText = segments?.length ? `【事業セグメント（名称のみ）】${segments.join(', ')}` : '';

  const ceoIntentText = ceoIntent?.trim() ? sanitize(ceoIntent, 600) : '';
  const ceoProposal = isStage2AiProposal(ceoIntentText);

  const suggestionList = (items: string[] | undefined) => {
    const list = (items ?? []).filter(Boolean);
    if (list.length === 0) return 'なし';
    return `${list.slice(0, 3).join(' / ')}${list.length > 3 ? `（ほか${list.length - 3}件は省略）` : ''}`;
  };
  const swotSuggestionsBlock =
    swotSuggestions && (swotSuggestions.opportunity?.length || swotSuggestions.threat?.length)
      ? `
【AI提案のSWOT候補（参考・未選択。経営者が採用・確定したものではない）】
- 提案機会: ${suggestionList(swotSuggestions.opportunity)}
- 提案脅威: ${suggestionList(swotSuggestions.threat)}`
      : '';
  const latestIssueRows = Array.isArray(swotSuggestions?.issueAnalysis?.issues) ? swotSuggestions.issueAnalysis.issues.slice(0, 5).map((issue: any) => {
    const edited = swotSuggestions.issueEdits?.[issue.id] ?? {};
    const base = swotSuggestions.issueEditBases?.[issue.id];
    const value = (key: string, max: number) => sanitize(issueEditMatchesLatest(base, issue) ? (edited as any)[key] ?? issue[key] : issue[key], max);
    return { id: sanitize(issue.id, 120), origin: '最新AI分析（ユーザー編集フィールドを反映）', title: value('title', 160), content: value('content', 900), importance: value('importance', 500), impact: value('impact', 500), evidence: value('evidence', 500), crossSwot: value('crossSwot', 500), unknowns: value('unknowns', 350), priority: issue.priority };
  }) : [];
  const latestIssueIds = new Set(latestIssueRows.map((issue: any) => issue.id));
  const retainedEditedRows = Object.entries(swotSuggestions?.issueEditBases ?? {}).filter(([id, base]: [string, any]) => {
    const edits = swotSuggestions?.issueEdits?.[id] ?? {};
    const latest = (swotSuggestions?.issueAnalysis?.issues ?? []).find((issue: any) => String(issue.id ?? '') === id);
    return (!latestIssueIds.has(id) || !issueEditMatchesLatest(base, latest)) && Object.entries(edits).some(([field, value]) => value !== base?.[field]);
  }).slice(0, 5).map(([id, base]: [string, any]) => {
    const edited = swotSuggestions?.issueEdits?.[id] ?? {};
    const value = (key: string, max: number) => sanitize((edited as any)[key] ?? base?.[key], max);
    return { id: sanitize(id, 120), origin: '前回分析から保持した経営者編集（最新AI案とは別）', title: value('title', 160), content: value('content', 900), importance: value('importance', 500), impact: value('impact', 500), evidence: value('evidence', 500), crossSwot: value('crossSwot', 500), unknowns: value('unknowns', 350), priority: base?.priority };
  });
  const issueAnalysisRows = [...latestIssueRows, ...retainedEditedRows];
  const issueAnalysisBlock = issueAnalysisRows.length
    ? `\n【重要な経営課題（ユーザー編集を反映）】\n${JSON.stringify(issueAnalysisRows)}\n候補や仮説を経営者の決定として断定しない。`
    : '';
  const referencedIndexes = new Set<number>([
    ...((swotSuggestions?.insights?.opportunity ?? []).map((x: any) => x.sourceIndex).filter(Number.isInteger)),
    ...((swotSuggestions?.insights?.threat ?? []).map((x: any) => x.sourceIndex).filter(Number.isInteger)),
    ...((swotSuggestions?.evidence?.findings ?? []).map((x: any) => x.sourceIndex).filter(Number.isInteger)),
  ]);
  const sourceRows = (swotSuggestions?.sources ?? []).filter((source: any) => referencedIndexes.has(source.index)).slice(0, 8).map((source: any) => ({ index: source.index, title: sanitize(source.title, 160), url: sanitize(source.url, 500), verified: source.contentVerified === true }));
  const findingRows = (swotSuggestions?.evidence?.findings ?? []).filter((finding: any) => referencedIndexes.has(finding.sourceIndex)).slice(0, 12).map((finding: any) => ({ sourceIndex: finding.sourceIndex, theme: sanitize(finding.theme, 100), statement: sanitize(finding.statement, 500) }));
  const evidenceBlock = sourceRows.length || findingRows.length ? `\n【外部分析根拠（出典付き・事実と未確認を区別）】\n${JSON.stringify({ findings: findingRows, sources: sourceRows })}` : '';
  const { human, ai } = splitStage2Answers(answers12);
  const formatTopics = (rows: Record<string, unknown>[]) => rows
    .filter((answer) => typeof answer.answer === 'string' && answer.answer.trim())
    .map((answer) => `${String(answer.question ?? answer.title ?? answer.id ?? '問い').slice(0, 200)}: ${String(answer.answer).slice(0, 1200)}`)
    .join('\n').slice(0, 8000);


  // ★North Star Metricsブロック
  const northStarBlock =
    companyTargets && companyTargets.length > 0
      ? `
【会社の数値目標（North Star Metrics）】
${companyTargets
  .map((target) => {
    // linkedIssueIds を issueBlocks のタイトルに解決
    const linkedIssueTitles = target.linkedIssueIds
      .map((issueId: string) => {
        // issueId は IssueBlock.title として保存されている
        const matchedIssue = issueBlocks.find((ib) => ib.title === issueId);
        return matchedIssue ? matchedIssue.title : issueId;
      })
      .filter(Boolean);

    // 範囲表記（low/highがあれば）
    const rangeText = target.low !== undefined && target.high !== undefined
      ? `（${target.low}〜${target.high}）`
      : target.low !== undefined
      ? `（最低: ${target.low}）`
      : target.high !== undefined
      ? `（最大: ${target.high}）`
      : '';

    // 年度表記
    const dueYearText = target.dueYear ? `【到達年度: ${target.dueYear}年】` : '';

    // 紐付論点
    const linkedIssuesText = linkedIssueTitles.length > 0
      ? `【紐付論点】${linkedIssueTitles.join(' / ')}`
      : '【紐付論点】未入力';

    return `
- ${target.label}: ${target.base}${target.unit}${rangeText}
  ${dueYearText}
  ${linkedIssuesText}
  ${target.rationale}`.trim();
  })
  .join('\n')}`
      : '【会社の数値目標（North Star Metrics）】（未入力）';

  const mustCeo = compact.ceoIntent ? [compact.ceoIntent] : [];
  const mustMission = compact.mvv.mission ? [compact.mvv.mission] : [];
  const mustVision = compact.mvv.vision ? [compact.mvv.vision] : [];
  const mustValue = compact.mvv.value ? [compact.mvv.value] : [];
  const mustS = compact.swot.S;
  const mustW = compact.swot.W;
  const mustO = compact.swot.O;
  const mustT = compact.swot.T;

  const mustQuotesBlock = `
【判断に使う短いキーワード（長文引用禁止）】
- CEO意図: ${mustCeo.length ? mustCeo.join(' / ') : '（未入力）'}
- Mission: ${mustMission.length ? mustMission.join(' / ') : '（未入力）'}
- Vision: ${mustVision.length ? mustVision.join(' / ') : '（未入力）'}
- Value: ${mustValue.length ? mustValue.join(' / ') : '（未入力）'}
- 強みS: ${mustS.length ? mustS.join(' / ') : '（未入力）'}
- 弱みW: ${mustW.length ? mustW.join(' / ') : '（未入力）'}
- 機会O: ${mustO.length ? mustO.join(' / ') : '（未入力）'}
- 脅威T: ${mustT.length ? mustT.join(' / ') : '（未入力）'}
`.trim();

  const mustFollow = `【重要（厳守・整合性チェック）】
- 事業セグメントがある場合、本文に各セグメント名を1回以上登場させ、主要顧客を具体語で書く（一般論禁止）
- 第1章または第3章の冒頭に「当社の事業と顧客」という小見出しを入れる（未入力なら未入力と明記）
- 事業ごとの役割分担は根拠がある場合のみ書き、必ず3分類に当てはめない
- 売上成長率・利益率などから読める事実を第1章で示す。その原因は「（仮説）」と明記する
【戦略判断MUST】
- 第2章の1行目は「戦略結論：」で始め、最も重要な戦略仮説と経営上の優先順位・選択を示す
- 勝ち筋は2〜3案。各案に「重要課題・機会」「戦略の方向性」「成功する根拠」「克服すべき障害・リスク」「経営判断」を入れる（顧客課題・自社が選ばれる理由は該当する戦略のみ）
- 「成長機会の最大化」「収益性の改善」「事業構成の転換」など一般語だけの見出しは禁止。事業名・顧客・指標・提供価値を含める
- 各90日アクションは、調査・分析そのものではなく、経営会議で判断できる成果物名まで書く
- 入力にない具体数値・制度・保有能力は事実として書かず、「戦略仮説」「検証候補」「判断すべき事項」として書く
- 各勝ち筋に「やめること」「変えるルール」「優先順位の変更」のいずれかを含める
【整合性MUST】
- CEO意図が入力されている場合、第1章（現状）に「CEO意図から見た危機・必然性」を1段落含める
- 第2章では、SWOTを長文引用せず、各ブロックの「根拠キーワード」に最大4語で圧縮する
- 第2章では、SWOTのうち戦略の根拠となる要素を各勝ち筋の成功する根拠または根拠キーワードで示す
- ★第2章は各ブロックに「根拠キーワード：... / ... / ... / ...」を必ず含める
- ★第2章の3ブロックで、同じ根拠キーワードを機械的に繰り返さない
- 第3章（未来像）には、MVV（特にVision/Mission/Value）のキーワードを最低1つ含める
- 第3章（未来像）には、顧客の利用シーン（どの顧客が、どの場面で、何を実現するか）を最低1つ含める
- 第4章（90日計画）には、Value（行動原則）に沿った実行ルールを最低1つ組み込む
- CEO/MVV/SWOTが空の場合は「★未入力のため一般化した」と明記してハルシネーションを防ぐ
- ★論点が未入力の場合は「★論点未入力のため一般化した」を第1章の冒頭に明記する`;

  return `${businessSegmentsPreamble || ''}${segmentsText ? segmentsText + '\n\n' : ''}${portfolioText || ''}

${mustQuotesBlock}

${mustFollow}

【STAGE1で特定された論点】
${issueBlocksText}

【財務指標サマリ】
${metricsText}
${metricsSummary?.overallNote ? `所感: ${metricsSummary.overallNote}` : ''}

【CEO意図・経営者の思い】
${!ceoProposal && ceoIntentText ? `"${ceoIntentText}"` : '（未入力）'}

【MVV（ミッション・ビジョン・バリュー）】
- Mission: ${sanitize(mvv.mission, 300) || '（未入力）'}
- Vision: ${sanitize(mvv.vision, 300) || '（未入力）'}
- Value: ${sanitize(mvv.value, 300) || '（未入力）'}
${mvv.thought ? `- 経営者の思い: ${sanitize(mvv.thought, 500)}` : ''}

【SWOT分析】
- 強み: ${sanitize(swotCompact.strength, SWOT_FIELD_MAX_CHARS) || '（未入力）'}
- 弱み: ${sanitize(swotCompact.weakness, SWOT_FIELD_MAX_CHARS) || '（未入力）'}
- 機会: ${sanitize(swotCompact.opportunity, SWOT_FIELD_MAX_CHARS) || '（未入力）'}
- 脅威: ${sanitize(swotCompact.threat, SWOT_FIELD_MAX_CHARS) || '（未入力）'}${swotSuggestionsBlock}${evidenceBlock}${issueAnalysisBlock}

${northStarBlock}

【人が入力した12の議論テーマへの回答】
${formatTopics(human) || '未回答'}

【AIが作成した未確認の仮回答・方針案（本人の意思や決定として扱わない）】
${[ceoProposal ? ceoIntentText : '', formatTopics(ai)].filter(Boolean).join('\n') || '—'}

${industry ? `【業種】${industry}` : ''}

上記の情報を踏まえ、4章ストーリーと勝ち筋候補（2〜3案）を生成してください。第1章はSWOTと業績から全社が判断すべき論点を整理する。第2章と勝ち筋候補では、既存事業の注力・維持・縮小・撤退、新規事業の探索、人材・資金・設備の配分方針を、根拠がある範囲で比較する。勝ち筋候補は全社として選べる方向性にし、施策やプロジェクトだけを候補にしない。確定SWOTで選んだ機会・脅威を優先し、未選択候補の重大な見落としは参考論点として示す。
上記キーワードは長文引用せず、必要な箇所に短く織り込んでください。
第1章は必ず「論点サマリ：」を含め、根拠指標を可能な範囲で引用してください。
第2章は必ず固定書式（1)〜3)）の"文字列"で返し、先頭行は「戦略結論：」、各ブロックには「根拠キーワード」行を必ず含めてください。
入力にない数値・制度・保有能力は事実として断定せず、（仮説）として扱ってください。`;
}

/* ===== 反映不足時のリペア（2nd pass） ===== */
function buildRepairSystemPrompt(): string {
  return `
あなたは経営戦略コンサルタント兼エディタです。
与えられたJSON（storyDraft/winPatternsCandidate）を「最小限の修正」で要件に適合させてください。

【★★★最重要：返却形式（必須）★★★】
- 出力は VALID JSON のみ（絶対に説明文・markdown・code fence 禁止）
- 必ず以下の形式で返す（括弧内は例）：
  {"storyDraft": [...], "winPatternsCandidate": [...]}
- storyDraft は「4つの章すべて」を配列で返す（差分だけでなく全体）
- 各章は {"title": "第X章：...", "body": "..."} の形式
- body は必ず「文字列」（オブジェクト/配列は禁止）

【厳守】
- コードブロック（markdown フェンス）は絶対に使用禁止
- JSON形式が壊れていないことを確認してから返す
- 既存の構造（キー名/配列数/章タイトル）は維持
- 修正対象は主に storyDraft[i].body（文字列のみ）
- 第2章は固定書式を維持し、不足している項目だけを短く追記する
- 第2章の先頭が「戦略結論：」で始まっていない場合は必ず追加する
- 各勝ち筋に「重要課題・機会」「戦略の方向性」「成功する根拠」「克服すべき障害・リスク」「経営判断」「根拠キーワード」がない場合は追加する。根拠が不足するものは「（仮説）」と明記する
- 顧客課題や「自社が選ばれる理由」は、該当する戦略にのみ追記する。全戦略へ機械的に追加しない
- 組織改革・生産性・品質・収益改善などの内部改革戦略は、その対象と手段を維持し、顧客価値の新規創出戦略へ書き換えない
- 第2章の各ブロックに「根拠キーワード：... / ... / ... / ...」を必ず含める（最大4語）
- 第2章の3ブロックで、同じ根拠キーワードを機械的に繰り返さない
- 入力にない数値・制度・保有能力は事実として書かず、「戦略仮説」「検証候補」「判断すべき事項」に書き換える
- 「成長機会の最大化」「収益性の改善」など一般語だけの勝ち筋名は、入力に含まれる事業名・顧客・指標・MVV・SWOT具体語を含む名前へ修正する
- 90日アクションが「調査」「分析」だけの場合は、投資配分案・撤退候補・重点顧客・重点KPI・部門展開方針など、意思決定成果物を短く追記する
- SWOTやMVVの長文引用は禁止。短いキーワードに圧縮する
- 文章量は必要最低限の追記に留める（全面書き換え禁止）
- JSON の特殊文字（ダブルクォート、バックスラッシュなど）は必ずエスケープする
`.trim();
}

function buildRepairUserPrompt(
  original: any,
  missing: string[],
  must: ReturnType<typeof buildMustQuotePhrases>
): string {
  return `
【不足している要件（これを満たすよう最小限修正）】
${missing.length > 0 ? missing.map((m, i) => `${i + 1}. ${m}`).join('\n') : '（なし）'}

【参考キーワード（長文引用禁止・必要なものだけ短く使う）】
- CEO意図: ${must.ceo.length ? must.ceo.join(' / ') : '（未入力）'}
- Mission: ${must.mission.length ? must.mission.join(' / ') : '（未入力）'}
- Vision: ${must.vision.length ? must.vision.join(' / ') : '（未入力）'}
- Value: ${must.value.length ? must.value.join(' / ') : '（未入力）'}
- 強み(S): ${must.s.length ? must.s.join(' / ') : '（未入力）'}
- 弱み(W): ${must.w.length ? must.w.join(' / ') : '（未入力）'}
- 機会(O): ${must.o.length ? must.o.join(' / ') : '（未入力）'}
- 脅威(T): ${must.t.length ? must.t.join(' / ') : '（未入力）'}

【修正対象JSON（4章すべてを返してください）】
${safeStringify(original)}

【返却チェックリスト】
- [ ] 返却は VALID JSON のみ（説明文なし）
- [ ] コードブロック（markdown フェンス）は使わない
- [ ] storyDraft は4つの章すべてを含む
- [ ] 各 body は文字列型
- [ ] 不足要件をすべて満たす内容
`.trim();
}

/**
 * SDK の自動再試行は無効化し、再試行の可否は呼び出し側の時間予算で決める。
 * タイムアウトは SDK の timeout と中断シグナルの両方で打ち切る。
 */
async function createChatCompletion(
  params: ReturnType<typeof getOpenAIModelParamsForProcess>,
  messages: ChatCompletionMessageParam[],
  timeoutMs: number
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await openai.chat.completions.create(
      { ...params, messages },
      { signal: controller.signal, timeout: timeoutMs, maxRetries: 0 }
    );
  } catch (error) {
    if (controller.signal.aborted) {
      throw new DOMException('Draft AI call exceeded its time budget', 'TimeoutError');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function describeError(e: unknown) {
  const err = e as { name?: unknown; status?: unknown; message?: unknown } | null;
  return {
    name: typeof err?.name === 'string' ? err.name : undefined,
    status: typeof err?.status === 'number' ? err.status : undefined,
    message: typeof err?.message === 'string' ? err.message : String(e),
  };
}

function draftFailureResponse(e: unknown, totalDurationMs: number) {
  const isTimeout = describeError(e).name === 'TimeoutError' || isTimeoutError(e);
  return NextResponse.json(
    {
      ok: false,
      stage: isTimeout ? 'openai-timeout' : 'openai-failed',
      error: isTimeout ? 'AI生成が時間内に完了しませんでした' : 'AI生成に失敗しました',
      details: { totalDurationMs, isTimeout, errorStatus: describeError(e).status ?? null },
    },
    { status: isTimeout ? 504 : 502 }
  );
}

/** 4章がすべて本文を持ち、勝ち筋候補が1件以上あるときだけ完全とみなす */
function isCompleteDraftOutput(story: { body: string }[], winPatternCount: number): boolean {
  return (
    story.length === CHAPTER_TITLES.length &&
    story.every((ch) => ch.body.trim() !== '' && ch.body !== CHAPTER_FALLBACK) &&
    winPatternCount > 0
  );
}

/* ===== APIハンドラ ===== */
export async function POST(req: NextRequest) {
  const t0 = Date.now();
  const host = req.headers.get('host') || 'unknown';
  const method = req.method;
  const contentLength = req.headers.get('content-length') || '?';
  console.log('[stage2/generate-draft] ★REQUEST RECEIVED★', {
    at: new Date().toISOString(),
    host,
    method,
    contentLength,
    openaiKeyExists: !!process.env.OPENAI_API_KEY,
    openaiModel: TEXT_MODEL,
  });

  try {
    // Bearer token authentication and membership validation
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      console.error('[stage2/generate-draft] Auth failed: no userId');
      return NextResponse.json({ ok: false, stage: 'auth', error: 'unauthorized' }, { status: 401 });
    }

    let body: any;
    try {
      body = await req.json();
    } catch (e) {
      console.error('[stage2/generate-draft] JSON parse error (request body):', e);
      return NextResponse.json({ ok: false, stage: 'request-parse', error: 'Invalid JSON in request body' }, { status: 400 });
    }

    // ★ PING モード判定（最初に、認証のみで許可）
    if (body.__ping === true || body.__ping === 'true') {
      console.log('[stage2/generate-draft] PING MODE - immediate pong response');
      const pingMembership = await requireMembership(admin, userId);
      if (!pingMembership) {
        return NextResponse.json({ __pong: false, error: 'unauthorized' }, { status: 401 });
      }
      return NextResponse.json(
        { __pong: true, timestamp: new Date().toISOString(), message: 'API is alive' },
        { status: 200 }
      );
    }

    // ★ 通常生成フロー：strategyDataId を取得・必須チェック
    const requestedStrategyDataId = [
      body.strategyDataId,
      body.strategy_data_id,
      body.strategyId,
      body.strategy_id,
    ].find((id) => typeof id === 'string' && id.trim());

    if (!requestedStrategyDataId) {
      return NextResponse.json({ ok: false, error: 'strategyDataId is required' }, { status: 400 });
    }

    // strategy_data.company_id を取得
    const { data: strategyRecord, error: strategyError } = await admin
      .from('strategy_data')
      .select('company_id')
      .eq('id', requestedStrategyDataId)
      .maybeSingle();

    if (strategyError || !strategyRecord || !strategyRecord.company_id) {
      return NextResponse.json({ ok: false, error: 'strategyDataId not found or invalid' }, { status: 404 });
    }

    const strategyCompanyId = strategyRecord.company_id;

    // ★ strategyCompanyId を明示指定して membership を検証
    const membershipForStrategy = await requireMembership(admin, userId, strategyCompanyId);
    if (!membershipForStrategy) {
      return NextResponse.json({ ok: false, error: 'not a member of this company' }, { status: 403 });
    }

    // ★ Role チェック: manager 以上のみ許可
    try {
      await assertMinRole(membershipForStrategy, 'manager');
    } catch {
      console.error('[stage2/generate-draft] Auth failed: insufficient_role');
      return NextResponse.json({ ok: false, stage: 'auth', error: 'insufficient_role' }, { status: 403 });
    }

    console.log('[stage2/generate-draft] ★API KEY & MODEL CHECK★');
    if (!process.env.OPENAI_API_KEY) {
      console.error('[stage2/generate-draft] CRITICAL: OPENAI_API_KEY is missing');
      return NextResponse.json({ ok: false, stage: 'env-check', error: 'OPENAI_API_KEY is missing' }, { status: 500 });
    }

    const parseResult = InputSchema.safeParse(body);
    if (!parseResult.success) {
      console.error('[stage2/generate-draft] input validation failed', parseResult.error.flatten());
      return NextResponse.json({ error: 'Invalid input', details: parseResult.error.format() }, { status: 400 });
    }

    console.log('[stage2/generate-draft] ★INPUT VALIDATION PASSED★');
    const input = parseResult.data;

    console.log('[stage2/generate-draft] ★PAYLOAD SUMMARY★', {
      issueBlocksCount: input.issueBlocks?.length ?? 0,
      businessSegmentsCount: input.businessSegments?.length ?? 0,
      hasCeoIntent: !!input.ceoIntent?.trim(),
      hasMVV: {
        mission: !!input.mvv?.mission?.trim(),
        vision: !!input.mvv?.vision?.trim(),
        value: !!input.mvv?.value?.trim(),
      },
      hasSWOT: {
        strength: !!input.swot?.strength?.trim(),
        weakness: !!input.swot?.weakness?.trim(),
        opportunity: !!input.swot?.opportunity?.trim(),
        threat: !!input.swot?.threat?.trim(),
      },
      hasMetricsSummary: !!input.metricsSummary,
      hasCompanyTargets: (input.companyTargets?.length ?? 0) > 0,
      hasBusinessPortfolio: !!input.businessPortfolio,
      hasIndustry: !!input.industry?.trim(),
      hasSegments: (input.segments?.length ?? 0) > 0,
    });

    // ★生成されない主因の撤去：issueBlocks空でも続行（ただしログで警告）
    if ((input.issueBlocks?.length ?? 0) === 0) {
      console.warn('[stage2/generate-draft] issueBlocks is empty -> proceed with generalized draft');
    }

    const compact = compactPayload(input);

    console.log('[stage2/generate-draft] ★BUILDING PROMPTS★');
    const systemPrompt = buildSystemPrompt();
    const userPrompt = buildUserPrompt(input, compact);
    const totalPromptLen = systemPrompt.length + userPrompt.length;
    console.log('[stage2/generate-draft] ★PROMPTS BUILT★', {
      systemLen: systemPrompt.length,
      userLen: userPrompt.length,
      totalLen: totalPromptLen,
      systemPreview: systemPrompt.slice(0, 200),
    });

    const deadlineAt = t0 + DRAFT_TOTAL_BUDGET_MS;
    const remainingMs = () => remainingBudgetMs(deadlineAt, Date.now());
    const messages: ChatCompletionMessageParam[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ];

    // 【入力充足度ログ】OpenAI呼び出し直前に観測ログを出力
    const requestId = req.headers.get('x-request-id') || `req_${Date.now()}`;
    const strategyDataId = requestedStrategyDataId;
    const hasCompanyInfo = !!(compact.mvv.mission || compact.mvv.vision || compact.mvv.value);
    const hasStage1Context = !!(compact.mvv.mission || compact.mvv.vision);
    const hasStage2Answers = compact.issueBlocks.length > 0;
    const hasStage2Story = false; // stage2-draft では既に完成ストーリーはない
    const hasStage3Context = compact.businessSegments.length > 0;
    const hasStage4Context = false; // stage2-draft では执行計画ない

    const inputFlags = [hasCompanyInfo, hasStage1Context, hasStage2Answers, hasStage2Story, hasStage3Context, hasStage4Context];
    const meaningfulInputScore = Math.round((inputFlags.filter(Boolean).length / inputFlags.length) * 100);

    const suspiciousKeywords = checkSuspiciousKeywords(userPrompt);

    logInputGuard({
      requestId,
      apiName: 'stage2/generate-draft',
      companyId: strategyCompanyId,
      strategyId: strategyDataId,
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

    // The first draft runs within a 48-second AI request budget; deeper analysis has its own call.
    const draftParams = {
      ...getOpenAIModelParamsForProcess('stage2Draft'),
      reasoning_effort: 'medium' as const,
    };
    if (process.env.NODE_ENV === 'development' || process.env.DEBUG_AI_MODELS === '1') {
      console.log(`[AI] stage2-draft → ${draftParams.model}`);
    }

    console.log('[stage2/generate-draft] ★BEFORE OPENAI 1ST ATTEMPT★', {
      budgetMs: DRAFT_TOTAL_BUDGET_MS,
      elapsedMs: `${Date.now() - t0}ms`,
      remainingMs: remainingMs(),
      timeoutMs: initialAttemptTimeoutMs(remainingMs()),
      systemPromptLen: systemPrompt.length,
      userPromptLen: userPrompt.length,
      totalPromptLen,
      compactInfo: {
        issueBlocksCount: compact.issueBlocks.length,
        swotCounts: {
          S: compact.swot.S.length,
          W: compact.swot.W.length,
          O: compact.swot.O.length,
          T: compact.swot.T.length,
        },
        segmentsCount: compact.businessSegments.length,
      },
    });

    let completion: Awaited<ReturnType<typeof createChatCompletion>>;
    let tOpenAIStart = Date.now();
    try {
      completion = await createChatCompletion(draftParams, messages, initialAttemptTimeoutMs(remainingMs()));
    } catch (e: unknown) {
      const first = describeError(e);
      console.error('[stage2/generate-draft] ★1ST OPENAI ATTEMPT FAILED★', {
        durationMs: `${Date.now() - tOpenAIStart}ms`,
        remainingMs: remainingMs(),
        errorName: first.name,
        errorStatus: first.status,
        errorMessage: first.message,
      });

      const retryMs = first.name !== 'TimeoutError' && isTransientError(e) ? retryTimeoutMs(remainingMs()) : null;
      if (retryMs === null) {
        return draftFailureResponse(e, Date.now() - t0);
      }

      console.log('[stage2/generate-draft] ★BEFORE OPENAI 2ND ATTEMPT★', {
        timeoutMs: retryMs,
        remainingMs: remainingMs(),
        reason: 'transient error',
      });
      tOpenAIStart = Date.now();
      try {
        completion = await createChatCompletion(draftParams, messages, retryMs);
      } catch (e2: unknown) {
        const second = describeError(e2);
        console.error('[stage2/generate-draft] ★BOTH OPENAI ATTEMPTS FAILED★', {
          durationMs: `${Date.now() - tOpenAIStart}ms`,
          remainingMs: remainingMs(),
          attempt1_error: describeError(e).message,
          attempt2_name: second.name,
          attempt2_status: second.status,
          attempt2_error: second.message,
        });
        return draftFailureResponse(e2, Date.now() - t0);
      }
    }

    const raw = completion.choices?.[0]?.message?.content?.trim() || '';
    const choice = completion.choices?.[0];
    console.log('[stage2/generate-draft] ★OPENAI RESPONSE DIAGNOSTIC★', {
      finishReason: choice?.finish_reason,
      hasContent: Boolean(choice?.message?.content),
      contentLength: choice?.message?.content?.length ?? 0,
      promptTokens: completion.usage?.prompt_tokens,
      completionTokens: completion.usage?.completion_tokens,
      totalTokens: completion.usage?.total_tokens,
    });
    console.log('[stage2/generate-draft] ★AFTER OPENAI SUCCESS★', {
      durationMs: `${Date.now() - tOpenAIStart}ms`,
      remainingMs: remainingMs(),
      rawLen: raw.length,
    });

    console.log('[stage2/generate-draft] ★JSON PARSE START★', { rawLen: raw.length });

    const { parsed, diagnostic } = extractJsonLoose(raw);
    console.log('[stage2/generate-draft] ★JSON PARSE RESULT★', diagnostic);

    if (!parsed) {
      console.error('[stage2/generate-draft] ★JSON PARSE FAILED★', {
        diagnostic,
      });
      return NextResponse.json(
        {
          ok: false,
          stage: 'json-parse-failed',
          error: 'Failed to parse AI response',
          details: {
            diagnostic,
            rawLen: raw.length,
          },
        },
        { status: 500 }
      );
    }

    let storyDraft = parsed.storyDraft || parsed.story || parsed.chapters || [];
    if (!Array.isArray(storyDraft)) storyDraft = [];

    if (process.env.NODE_ENV === 'development') {
      console.log(
        '[stage2/generate-draft] parsed.storyDraft lengths:',
        (storyDraft as any[]).map((ch: any, i: number) => `Ch${i}: ${(ch?.body || ch?.content || '').length}`)
      );
    }

    const normalizedStory = CHAPTER_TITLES.map((title, i) => {
      const ch = (storyDraft as any[])[i] ?? null;
      const bodyText = normalizeChapterBody(ch, CHAPTER_FALLBACK);
      return {
        title,
        body: sanitize(bodyText || CHAPTER_FALLBACK, 8000),
      };
    });

    if (process.env.NODE_ENV === 'development') {
      console.log(
        '[stage2/generate-draft] normalizedStory lengths:',
        normalizedStory.map((ch, i) => `Ch${i}: ${ch.body.length}`)
      );
    }

    let winPatternsCandidate = parsed.winPatternsCandidate || parsed.winPatterns || parsed.candidates || [];
    if (!Array.isArray(winPatternsCandidate)) winPatternsCandidate = [];

    const normalizedWinPatterns = (winPatternsCandidate as any[]).slice(0, 5).map((wp: any, i: number) => ({
      id: wp.id || generateId(),
      name: sanitize(wp.name || wp.title || `勝ち筋候補 ${i + 1}`, 100),
      valueDrivers: Array.isArray(wp.valueDrivers)
        ? wp.valueDrivers.map((v: any) => sanitize(String(v), 50))
        : Array.isArray(wp.valueDriver)
        ? wp.valueDriver.map((v: any) => sanitize(String(v), 50))
        : [],
      rationale: sanitize(wp.rationale || wp.reason || '', 900),
      tradeoffs: sanitize(wp.tradeoffs || wp.tradeoff || '', 900),
      scope: wp.scope === 'segment' ? 'segment' : 'company',
    }));

    const aiWinPatternCount = normalizedWinPatterns.length;

    if (!isCompleteDraftOutput(normalizedStory, aiWinPatternCount)) {
      console.error('[stage2/generate-draft] ★INCOMPLETE OUTPUT★', {
        chapterLengths: normalizedStory.map((ch) => ch.body.length),
        winPatternCount: aiWinPatternCount,
      });
      return NextResponse.json(
        { ok: false, stage: 'invalid-output', error: 'AI出力が不完全です（章または勝ち筋候補が欠けています）' },
        { status: 502 }
      );
    }

    // ===== 反映不足チェック → 時間が残っていれば2nd passで最小修正 =====
    const must = buildMustQuotePhrases(input);
    const missing = computeCoverageIssues(normalizedStory, must);

    let finalStory = normalizedStory;

    if (missing.length > 0) {
      const repairMs = repairTimeoutMs(remainingMs());
      if (repairMs === null) {
        console.warn('[stage2/generate-draft] ★REPAIR SKIPPED（時間予算不足）→ 初回結果を採用★', {
          missingCount: missing.length,
          remainingMs: remainingMs(),
        });
      } else {
        console.log('[stage2/generate-draft] ★REPAIR PHASE START★', {
          missingCount: missing.length,
          missing: missing.slice(0, 3),
          timeoutMs: repairMs,
          remainingMs: remainingMs(),
        });

        try {
          const repairParams = getOpenAIModelParamsForProcess('stage2DraftRepair', { temperature: 0.0 });
          const completionRepair = await createChatCompletion(
            repairParams,
            [
              { role: 'system', content: buildRepairSystemPrompt() },
              {
                role: 'user',
                content: buildRepairUserPrompt(
                  { storyDraft: normalizedStory, winPatternsCandidate: normalizedWinPatterns },
                  missing,
                  must
                ),
              },
            ],
            repairMs
          );

          const raw2 = completionRepair.choices?.[0]?.message?.content?.trim() || '';
          console.log('[stage2/generate-draft] ★AFTER REPAIR OPENAI CALL★', {
            raw2Len: raw2.length,
            remainingMs: remainingMs(),
          });

          const { parsed: parsed2, diagnostic: diag2 } = extractJsonLoose(raw2);
          console.log('[stage2/generate-draft] ★REPAIR JSON PARSE RESULT★', {
            diagnostic: diag2,
            hasStoryDraft: !!parsed2?.storyDraft,
            storyDraftIsArray: Array.isArray(parsed2?.storyDraft),
          });

          if (parsed2?.storyDraft && Array.isArray(parsed2.storyDraft)) {
            const repairedStory = CHAPTER_TITLES.map((title, i) => {
              const ch = (parsed2.storyDraft as any[])[i] ?? null;
              const bodyText = normalizeChapterBody(ch, CHAPTER_FALLBACK);
              return {
                title,
                body: sanitize(bodyText || CHAPTER_FALLBACK, 8000),
              };
            });

            const missingAfter = computeCoverageIssues(repairedStory, must);
            if (!isCompleteDraftOutput(repairedStory, aiWinPatternCount)) {
              console.warn('[stage2/generate-draft] ★REPAIR REJECTED (incomplete)★', {
                chapterLengths: repairedStory.map((ch) => ch.body.length),
              });
            } else if (missingAfter.length <= missing.length) {
              finalStory = repairedStory;
              console.log('[stage2/generate-draft] ★REPAIR APPLIED★', {
                missingBefore: missing.length,
                missingAfter: missingAfter.length,
                improvement: missing.length - missingAfter.length,
              });
            } else {
              console.warn('[stage2/generate-draft] ★REPAIR REJECTED (worse)★', {
                missingBefore: missing.length,
                missingAfter: missingAfter.length,
              });
            }
          } else {
            console.warn('[stage2/generate-draft] ★REPAIR PARSE FAILED → KEEP ORIGINAL★', {
              diagnostic: diag2,
              raw2Len: raw2.length,
              raw2First500: raw2.slice(0, 500),
            });
          }
        } catch (e: unknown) {
          const repairError = describeError(e);
          console.error('[stage2/generate-draft] ★REPAIR CALL FAILED → KEEP ORIGINAL★', {
            errorMessage: repairError.message,
            errorName: repairError.name,
            errorStatus: repairError.status,
          });
        }
      }
    }

    if (process.env.NODE_ENV === 'development') {
      console.log('[stage2/generate-draft] winPatternsCandidate count:', normalizedWinPatterns.length);
    }

    const result = {
      storyDraft: finalStory,
      winPatternsCandidate: normalizedWinPatterns,
    };

    const outputValidation = OutputSchema.safeParse(result);
    if (!outputValidation.success) {
      console.warn('[stage2/generate-draft] Output validation warning:', outputValidation.error.format());
    }

    const totalDurationMs = Date.now() - t0;
    // ★ 修正3：レスポンス返却直前ログ
    console.log('[stage2/generate-draft] END - preparing response', {
      storyDraftCount: finalStory.length,
      storyDraftLengths: finalStory.map((ch, i) => `Ch${i}: ${ch.body.length}`),
      winPatternsCount: normalizedWinPatterns.length,
      hasRepair: missing.length > 0,
      totalDurationMs: `${totalDurationMs}ms`,
      at: new Date().toISOString(),
    });

    // ★ 監査ログ記録（書き込みが遅くても、待ち時間を上限内に抑えて応答する）
    let auditTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const auditResult = await Promise.race([
        logAuditEvent({
          companyId: strategyCompanyId,
          actorUserId: userId,
          action: 'stage2_generate_draft',
          targetType: 'strategy_data',
          metadata: {
            storyDraftCount: finalStory.length,
            winPatternsCount: normalizedWinPatterns.length,
            issueBlocksCount: input.issueBlocks?.length || 0,
            hasMVV: !!input.mvv?.mission,
            hasSWOT: !!(input.swot?.strength || input.swot?.weakness || input.swot?.opportunity || input.swot?.threat),
            totalDurationMs,
          },
          ...extractAuditMetadata(req),
        }).then(() => 'written' as const),
        new Promise<'timeout'>((resolve) => {
          auditTimer = setTimeout(() => resolve('timeout'), DRAFT_AUDIT_WAIT_MS);
        }),
      ]);
      if (auditResult === 'timeout') {
        console.warn('[stage2/generate-draft] audit log wait exceeded; responding without confirmation', {
          waitMs: DRAFT_AUDIT_WAIT_MS,
        });
      }
    } catch (auditErr) {
      console.warn('[stage2/generate-draft] audit log failed (non-blocking):', auditErr);
    } finally {
      clearTimeout(auditTimer);
    }

    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error: any) {
    const status = error?.name === 'AbortError' ? 504 : 500;
    const totalDurationMs = Date.now() - t0;
    console.error('[stage2/generate-draft] ★★FATAL SERVER ERROR★★', {
      name: error?.name,
      message: error?.message || String(error),
      status,
      totalDurationMs: `${totalDurationMs}ms`,
      isAbortError: error?.name === 'AbortError',
      code: error?.code,
      cause: error?.cause ? String(error.cause) : undefined,
      stack: error?.stack ? error.stack.substring(0, 800) : 'no stack',
    });
    return NextResponse.json(
      {
        ok: false,
        stage: 'fatal-error',
        error: error?.message || 'Server error',
        details: {
          status,
          totalDurationMs,
          isTimeout: error?.name === 'AbortError',
          errorName: error?.name,
        },
      },
      { status }
    );
  }
}

/* 実行計画書のAI生成（サーバー側の新STAGE4専用の経路）。
 * 会社・戦略・プロジェクトを照合し、信頼できる保存データから入力を組み立て、既存の計画エンジンで草案を作る。
 * 同じプロジェクトの生成は1つだけ（生成の権利を取ってから、モデルを呼ぶ）。草案がある間は再生成しない。
 * 再生成のプレビューは、保存せずに新しい案を返す（権利も取らず、保存された計画書には触れない）。
 * モデルの呼び出しは外から渡す（本番は既存のモデル設定、検証はモック）。 */
import { ZodError } from 'zod';
import { runExecutionPlanEngine } from './generate';
import type { PlanIssue } from './types';
import type { PlanDocKey, PlanDocRecord } from './planDocumentStore';
import { stableIdOf } from './projectResolver';
import type { RawPlanInput, RawPlanStrategy } from './source';
import { allowed, type ServiceContext } from './planService';
import { inputErrorReportOf } from './inputIssue';

export type ModelReply = { text: string; finishReason?: string | null; model?: string | null; usage?: unknown };

export type GenerateDeps = {
  now: () => string;
  currentYm: () => string;
  /** 保存された戦略の行を、計画エンジンの入力（戦略の形）に変える */
  mapStrategy: (row: Record<string, unknown>) => RawPlanStrategy;
  /** モデルへの呼び出し口を作る。本番は既存のモデル設定で、検証はモック */
  modelFor: (raw: RawPlanInput) => Promise<(prompt: string) => Promise<ModelReply>>;
};

/* 失敗の原因。入力の不備・検証の不合格（INVALID）と、AI呼び出しの失敗（MODEL_FAILED）を区別する */
export type InvalidCause = 'INPUT' | 'VALIDATION';
export type ModelFailureCause = 'TIMEOUT' | 'TRANSPORT' | 'MODEL';

export type GenerateOutcome =
  | { status: 'CREATED'; record: PlanDocRecord }
  | { status: 'EXISTS'; record: PlanDocRecord }
  | { status: 'IN_PROGRESS' }
  | { status: 'NOT_FOUND' }
  | { status: 'DENIED' }
  | { status: 'INVALID'; messages: string[]; cause: InvalidCause }
  | { status: 'MODEL_FAILED'; message: string; cause: ModelFailureCause }
  | { status: 'FAILED'; message: string };

export type PreviewOutcome =
  | { status: 'PREVIEW'; draft: Record<string, unknown>; version: number }
  | { status: 'CONFLICT' }
  | { status: 'NOT_FOUND' }
  | { status: 'DENIED' }
  | { status: 'INVALID'; messages: string[]; cause: InvalidCause }
  | { status: 'MODEL_FAILED'; message: string; cause: ModelFailureCause }
  | { status: 'FAILED'; message: string };

const MODEL_FAILED_BY_CAUSE: Record<ModelFailureCause, string> = {
  TIMEOUT: 'AIの応答が時間内に返りませんでした。内容は保存されていません。少し時間をおいて、もう一度お試しください。',
  TRANSPORT: 'AIサービスへの接続に失敗しました。内容は保存されていません。通信の状況を確認して、もう一度お試しください。',
  MODEL: 'AIによる草案を作れませんでした。内容は保存されていません。もう一度お試しください。',
};
const VALIDATION_GUIDANCE = '計画書の検証で不合格になりました。既存の計画は変わっていません。STAGE3の内容を確認するか、もう一度生成してください。';
const AI_OUTPUT_GUIDANCE = 'AIの出力を計画書の形に整えられませんでした（システム側の問題です）。既存の計画は変わっていません。時間をおいて、もう一度生成してください。';
const REFERENCE_GUIDANCE = 'AIが作成した計画書の整合性を確認できませんでした。もう一度生成してください。既存の計画書は変更されていません。';
const RAW_OUTPUT_CODES = new Set(['JSON_NOT_FOUND', 'SCHEMA_INVALID']);
const ACTION_FIELD_CODES = new Set(['ACTION_CONTRACT_MISSING', 'VALUE_STAGE_MISSING']);

/* AI呼び出しの例外を、時間切れ・通信の失敗・モデルの応答の失敗に分ける（再試行の判断は呼び出し口で済んでいる） */
function modelCauseOf(e: unknown): ModelFailureCause {
  const err = e as { name?: unknown; status?: unknown } | null;
  const name = typeof err?.name === 'string' ? err.name : '';
  if (name === 'APIConnectionTimeoutError' || name === 'AbortError' || name === 'APIUserAbortError') return 'TIMEOUT';
  if (name === 'APIConnectionError') return 'TRANSPORT';
  if (typeof err?.status === 'number' && (err.status === 429 || err.status >= 500)) return 'TRANSPORT';
  return 'MODEL';
}

const SWOT_LABELS: Array<[keyof RawPlanStrategy, string]> = [
  ['strength', '強み'],
  ['weakness', '弱み'],
  ['opportunity', '機会'],
  ['threat', '脅威'],
];

const FAILED = '草案を保存できませんでした。もう一度お試しください。';

/* 入力（STAGE1〜3の保存データ）が計画エンジンの形に合わないときの理由。原因のSTAGEと項目名を日本語で示し、英語の詳細は開発者向けログに残す */
function inputMessages(e: ZodError): string[] {
  const { messages, developer } = inputErrorReportOf(e);
  console.error('[stage4-input] invalid', developer);
  return messages;
}

/* 計画エンジンの検証エラーを、利用者向けの文にする。AIの出力の形式の失敗は、利用者の入力の問題として示さない */
function validationMessagesOf(issues: PlanIssue[]): string[] {
  const errors = issues.filter((i) => i.severity === 'error');
  if (errors.some((i) => RAW_OUTPUT_CODES.has(i.code))) {
    console.error('[stage4-generate] engine invalid', errors.map((i) => `${i.code} ${i.path}`).join(', '));
    return [AI_OUTPUT_GUIDANCE];
  }
  if (errors.some((i) => i.code === 'SOURCE_REF_UNKNOWN')) {
    console.error('[stage4-generate] reference unresolved', issues.map((i) => `${i.severity} ${i.code} ${i.path} ${i.message}`).join(' / '));
    return [REFERENCE_GUIDANCE];
  }
  console.error('[stage4-generate] validation', errors.map((i) => ({
    code: i.code,
    path: i.path,
    ...(ACTION_FIELD_CODES.has(i.code) ? { message: i.message } : {}),
  })));
  return [...errors.map((i) => i.message), VALIDATION_GUIDANCE];
}
// 関数の上限（300秒）より長く作成中のままの行は、打ち切られた生成の残りとみなす
const STALE_GENERATION_MS = 6 * 60 * 1000;

function isStale(updatedAt: string, now: string): boolean {
  return Date.parse(now) - Date.parse(updatedAt) > STALE_GENERATION_MS;
}

/* 計画エンジンの結果を、保存する草案の形（画面と検証で同じ形）にする */
function toRunRecord(args: {
  result: Awaited<ReturnType<typeof runExecutionPlanEngine>>;
  raw: RawPlanInput;
  reply: ModelReply;
  createdAt: string;
  caseId: string;
  companyName: string;
  departmentName: string;
}): Record<string, unknown> {
  const { result, reply } = args;
  return {
    caseId: args.caseId,
    sentAt: args.createdAt,
    usage: reply.usage ?? null,
    costUsd: null,
    durationMs: 0,
    finishReason: reply.finishReason ?? 'UNKNOWN',
    model: reply.model ?? null,
    rawOutputSha256: '',
    rawOutput: reply.text,
    ok: result.ok,
    executionStartable: result.executionStartable,
    plan: result.plan,
    issues: result.issues,
    estimates: result.estimates,
    checks: [],
    context: { ...result.context, departmentName: args.departmentName },
    inputSummary: { companyName: args.companyName },
    generatedBy: 'SERVER',
  };
}

type Target = { key: PlanDocKey; raw: RawPlanInput; departmentName: string };
type Refusal =
  | { status: 'DENIED' }
  | { status: 'FAILED'; message: string }
  | { status: 'NOT_FOUND' }
  | { status: 'INVALID'; messages: string[]; cause: InvalidCause };

/* 所属・戦略・プロジェクトを照合し、保存データから計画エンジンの入力を作る（ここでは何も書かない） */
async function targetOf(
  ctx: ServiceContext,
  args: { companyId: string; strategyId: string; projectId: string },
  deps: GenerateDeps
): Promise<{ ok: true; target: Target } | { ok: false; refusal: Refusal }> {
  const access = await allowed(ctx, args.companyId);
  if (access === 'DENIED') return { ok: false, refusal: { status: 'DENIED' } };
  if (access === 'FAILED') return { ok: false, refusal: { status: 'FAILED', message: FAILED } };

  const row = await ctx.gateway.readStrategyRow(args.companyId, args.strategyId);
  if (!row.ok) return { ok: false, refusal: { status: 'FAILED', message: FAILED } };
  if (!row.value) return { ok: false, refusal: { status: 'NOT_FOUND' } };

  const strategy = deps.mapStrategy({ ...row.value, id: args.strategyId, company_id: args.companyId });
  const departments = Array.isArray(strategy.departments) ? (strategy.departments as Array<Record<string, unknown>>) : [];
  let departmentName = '';
  let hits = 0;
  for (const d of departments) {
    const projects = Array.isArray(d.projects) ? (d.projects as Array<Record<string, unknown>>) : [];
    const matched = projects.filter((p) => stableIdOf(p) === args.projectId).length;
    if (matched > 0 && hits === 0) departmentName = typeof d.name === 'string' ? d.name : '';
    hits += matched;
  }
  if (hits === 0) return { ok: false, refusal: { status: 'NOT_FOUND' } };
  if (hits > 1) {
    return {
      ok: false,
      refusal: { status: 'INVALID', cause: 'INPUT', messages: ['同じIDのプロジェクトが複数あるため、計画書を作れません。STAGE3でプロジェクトのIDを確認してください'] },
    };
  }

  const missing = SWOT_LABELS.filter(([k]) => {
    const v = strategy[k];
    return typeof v !== 'string' || !v.trim();
  }).map(([, label]) => label);
  if (missing.length > 0) {
    return {
      ok: false,
      refusal: { status: 'INVALID', cause: 'INPUT', messages: [`STAGE2のSWOT（${missing.join('・')}）が未入力のため、計画書を作れません`] },
    };
  }

  const key: PlanDocKey = { companyId: args.companyId, strategyId: args.strategyId, projectId: args.projectId };
  const raw: RawPlanInput = {
    membershipCompanyId: args.companyId,
    requestedStrategyId: args.strategyId,
    requestedProjectId: args.projectId,
    currentYm: deps.currentYm(),
    strategy,
  };
  return { ok: true, target: { key, raw, departmentName } };
}

/* 計画エンジンで草案を作成・検証する。モデルの応答が無ければ例外 */
async function draftWithModel(raw: RawPlanInput, deps: GenerateDeps, autoPilotWorkingDraft = false): Promise<{ result: Awaited<ReturnType<typeof runExecutionPlanEngine>>; reply: ModelReply }> {
  let reply: ModelReply | null = null;
  const callModel = await deps.modelFor(raw);
  const result = await runExecutionPlanEngine({
    raw,
    autoPilotWorkingDraft,
    callModel: async (prompt) => {
      reply = await callModel(prompt);
      return reply.text;
    },
  });
  if (!reply) throw new Error('model returned no reply');
  const replied = reply as ModelReply;
  if (!result.ok) console.error('[stage4-generate] model reply', { finishReason: replied.finishReason ?? 'null', chars: replied.text.length });
  return { result, reply };
}

/** Create an editable-format plan for a working STAGE3 candidate without registering the candidate as a live project. */
export async function generateWorkingPlan(
  raw: RawPlanInput,
  args: { companyName: string; departmentName: string },
  deps: GenerateDeps,
): Promise<{ ok: true; bundle: Record<string, unknown> } | { ok: false; message: string }> {
  try {
    const { result, reply } = await draftWithModel(raw, deps, true);
    if (!result.ok || !result.plan) {
      console.warn('[stage4-autopilot] invalid plan', result.issues.filter((issue) => issue.severity === 'error')
        .map(({ code, path }) => ({ code, path })));
      return { ok: false, message: validationMessagesOf(result.issues).join(' ') };
    }
    const bundle = toRunRecord({
      result, raw, reply, createdAt: deps.now(),
      caseId: `autopilot:${raw.requestedProjectId}`, ...args,
    });
    return { ok: true, bundle: { ...bundle, rawOutput: '', executionStartable: false, autoPilotFinanceVersion: 1, autoPilotOwnerProvisional: true } };
  } catch (error) {
    if (error instanceof ZodError) return { ok: false, message: inputMessages(error).join(' ') };
    return { ok: false, message: MODEL_FAILED_BY_CAUSE[modelCauseOf(error)] };
  }
}

export async function generatePlanDraft(
  ctx: ServiceContext,
  args: { companyId: string; strategyId: string; projectId: string; companyName: string },
  deps: GenerateDeps
): Promise<GenerateOutcome> {
  const found = await targetOf(ctx, args, deps);
  if (!found.ok) return found.refusal;
  const { key, raw, departmentName } = found.target;

  let claim = await ctx.gateway.claimGeneration(key, ctx.userId);
  if (!claim.ok) return { status: 'FAILED', message: FAILED };
  if (!claim.value.claimed && claim.value.existing.status === 'GENERATING' && isStale(claim.value.existing.updatedAt, deps.now())) {
    const failed = await ctx.gateway.failGeneration(key, ctx.userId);
    if (!failed.ok) return { status: 'FAILED', message: FAILED };
    claim = await ctx.gateway.claimGeneration(key, ctx.userId);
    if (!claim.ok) return { status: 'FAILED', message: FAILED };
  }
  if (!claim.value.claimed) {
    const existing = claim.value.existing;
    if (existing.status === 'DRAFT') return { status: 'EXISTS', record: existing };
    return { status: 'IN_PROGRESS' };
  }

  try {
    const { result, reply } = await draftWithModel(raw, deps);
    if (!result.ok || !result.plan) {
      await ctx.gateway.failGeneration(key, ctx.userId);
      return { status: 'INVALID', messages: validationMessagesOf(result.issues), cause: 'VALIDATION' };
    }
    const bundle = toRunRecord({
      result,
      raw,
      reply,
      createdAt: deps.now(),
      caseId: `gen:${key.projectId}`,
      companyName: args.companyName,
      departmentName,
    });
    const done = await ctx.gateway.completeGeneration(key, ctx.userId, bundle);
    if (!done.ok || !done.value) {
      await ctx.gateway.failGeneration(key, ctx.userId);
      return { status: 'FAILED', message: FAILED };
    }
    return { status: 'CREATED', record: done.value };
  } catch (e) {
    await ctx.gateway.failGeneration(key, ctx.userId);
    if (e instanceof ZodError) return { status: 'INVALID', messages: inputMessages(e), cause: 'INPUT' };
    console.error('[stage4-generate] draft failed', describeError(e));
    const cause = modelCauseOf(e);
    return { status: 'MODEL_FAILED', message: MODEL_FAILED_BY_CAUSE[cause], cause };
  }
}

/* 再生成のプレビュー：新しい案を返すだけで、保存もしない（生成の権利も取らない） */
export async function previewPlanDraft(
  ctx: ServiceContext,
  args: { companyId: string; strategyId: string; projectId: string; companyName: string },
  deps: GenerateDeps
): Promise<PreviewOutcome> {
  const found = await targetOf(ctx, args, deps);
  if (!found.ok) return found.refusal;
  const { key, raw, departmentName } = found.target;
  const before = await ctx.gateway.findPlan(key);
  if (!before.ok) return { status: 'FAILED', message: FAILED };
  if (!before.value || (before.value.status ?? 'DRAFT') !== 'DRAFT'
      || !Number.isSafeInteger(before.value.version) || before.value.version < 1) return { status: 'NOT_FOUND' };
  const version = before.value.version;
  try {
    const { result, reply } = await draftWithModel(raw, deps);
    if (!result.ok || !result.plan) {
      console.warn('[stage4-preview] invalid', result.issues.filter((i) => i.severity === 'error').map((i) => i.code).join(','));
      return { status: 'INVALID', messages: validationMessagesOf(result.issues), cause: 'VALIDATION' };
    }
    const draft = toRunRecord({
      result,
      raw,
      reply,
      createdAt: deps.now(),
      caseId: `preview:${key.projectId}`,
      companyName: args.companyName,
      departmentName,
    });
    const after = await ctx.gateway.findPlan(key);
    if (!after.ok) return { status: 'FAILED', message: FAILED };
    if (!after.value || (after.value.status ?? 'DRAFT') !== 'DRAFT') return { status: 'NOT_FOUND' };
    if (after.value.version !== version) return { status: 'CONFLICT' };
    return { status: 'PREVIEW', draft, version };
  } catch (e) {
    if (e instanceof ZodError) return { status: 'INVALID', messages: inputMessages(e), cause: 'INPUT' };
    console.error('[stage4-preview] draft failed', describeError(e));
    const cause = modelCauseOf(e);
    return { status: 'MODEL_FAILED', message: MODEL_FAILED_BY_CAUSE[cause], cause };
  }
}

function describeError(e: unknown): string {
  const o = (e && typeof e === 'object' ? e : {}) as { name?: unknown; status?: unknown; code?: unknown };
  const message = e instanceof Error ? e.message : String(e);
  return [o.name, o.status && `status=${String(o.status)}`, o.code && `code=${String(o.code)}`, message.slice(0, 300)]
    .filter(Boolean)
    .join(' ');
}

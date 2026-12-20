/* eslint-disable @typescript-eslint/no-explicit-any -- harness: the mocked module boundaries carry untyped fixtures */
// Live verification of the production consult route with synthetic (fictional) company data.
// Runs the real POST handler and the real OpenAI model; only Supabase reads are served from an isolated PGlite.
// Enabled only with LUNA_LIVE=1 (calls the external API and writes results outside the repository).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { NextRequest } from 'next/server';

const LIVE = process.env.LUNA_LIVE === '1';
const describeLive = LIVE ? describe : describe.skip;
const OUT_DIR = process.env.LUNA_LIVE_OUT ?? path.join(os.tmpdir(), 'luna-live');
const ROOT = process.cwd();
const COMPANY = '00000000-0000-4000-8000-00000000f001';
const MEMBER_USER = '00000000-0000-4000-8000-00000000f101';
const ADMIN_USER = '00000000-0000-4000-8000-00000000f102';
const STRATEGY = '00000000-0000-4000-8000-00000000f201';

jest.mock('openai', () => {
  const RealOpenAI = jest.requireActual('openai').default;
  return {
    __esModule: true,
    default: class {
      chat: { completions: { create: (req: any) => Promise<any> } };
      constructor(opts: any) {
        const real = new RealOpenAI(opts);
        this.chat = {
          completions: {
            create: async (req: any) => {
              const t0 = Date.now();
              const res = await real.chat.completions.create(req);
              (globalThis as any).__lunaCalls.push({
                startAt: t0,
                ms: Date.now() - t0,
                maxCompletionTokens: req.max_completion_tokens,
                reasoningEffort: req.reasoning_effort ?? null,
                system: req.messages?.[0]?.content ?? '',
                usage: res.usage ?? null,
                content: res.choices?.[0]?.message?.content ?? '',
              });
              return res;
            },
          },
        };
      }
    },
  };
});

jest.mock('@/utils/supabase/strategy', () => ({
  getFullStrategyDataByStrategyId: jest.fn(),
  getFullStrategyDataByCompany: jest.fn(),
}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: jest.fn(),
  requireMembership: jest.fn(),
  resolveCompanyIdFromStrategyId: jest.fn(),
}));
jest.mock('@/lib/supabase/agentLogs', () => ({ insertAgentLog: jest.fn(async () => undefined) }));
jest.mock('@/lib/externalFinancialSearch', () => ({ searchExternalFinancialData: jest.fn(async () => null) }));

import { getFullStrategyDataByStrategyId } from '@/utils/supabase/strategy';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership, resolveCompanyIdFromStrategyId } from '@/lib/server/rbacGuard';
import { POST } from '@/app/api/ask-ceo-agent/route';
import { buildStoredFinancePlan, FINANCE_PLAN_CALC_VERSION } from '@/utils/stage6/financePlanSnapshot';
import { FICTIONAL_STRATEGY_ROW } from '../quality/fictionalCompany';

type Role = 'admin' | 'manager' | 'member';
type Variant = 'draftOnly' | 'confirmed';

const DRAFT_STORY = [
  { title: '検討案', body: '製造工程の自動化投資を検討中（未決定）。実施の有無と時期は決まっていない。' },
];

// The fictional company's saved STAGE6 assumptions are re-issued for this harness's company id, so the
// stored plan is readable for this company only (the same rule the production read applies).
function storedPlanFor(companyId: string) {
  return buildStoredFinancePlan({
    domain: {
      assumptions: {
        minCashYen: 150_000_000, taxRate: 0.3, depreciationYen: null, arRatio: null, inventoryRatio: null, apRatio: null,
        targetRevenueYen: 1_000_000_000, targetOperatingIncomeYen: 70_000_000, targetYear: 2027,
      },
      existingLoans: [], newLoans: [], dividendsYen: {},
    },
    companyId,
    savedAt: '2026-10-20T00:00:00Z',
    meta: {
      calcVersion: FINANCE_PLAN_CALC_VERSION,
      companyId,
      baseYear: 2025,
      bsBaseYear: 2025,
      assumptionsHash: 'harness-a',
      sourceHash: 'harness-s',
      unconfirmed: { unapprovedReadyYen: 0, unclassifiedYen: 0, unscheduledYen: 0, candidateYen: 0, basisPendingYen: 0 },
      computedAt: '2026-10-20T00:00:00Z',
    },
  } as never);
}

/** The fictional company (MVV, confirmed story, finance, two departments, STAGE3 bridge, STAGE6 plan, simulation). */
function strategyFixture(variant: Variant) {
  return {
    ...FICTIONAL_STRATEGY_ROW,
    id: STRATEGY,
    companyId: COMPANY,
    csvFinanceData: { financePlanAssumptions: storedPlanFor(COMPANY) },
    ...(variant === 'draftOnly' ? { finalStoryFinal: undefined, finalStory: DRAFT_STORY } : {}),
  };
}

const KNOWLEDGE_ITEMS = [
  { id: 'f0000000-0000-4000-8000-000000000001', kind: 'action_guidelines', title: '行動指針・バリュー（架空）', summary: 'お客様の課題を先に確認し、部署を越えて協力する。成果はチームの成果として共有する。', roles: ['admin', 'manager', 'member'], jobs: [], source: '架空会社 行動指針 v1', survey: false,
    chunks: ['1. お客様の課題を、提案より先に確認する。2. 他部署の依頼は、自部署の負担も含めて相談し、役割を分ける。3. 成果は関わった全員の成果として共有する。'] },
  { id: 'f0000000-0000-4000-8000-000000000002', kind: 'evaluation_criteria', title: '人事評価制度・評価基準（架空）', summary: '成果、業務遂行、共通貢献の3区分で評価する。共通貢献には他部署への支援と情報共有を含む。', roles: ['admin', 'manager', 'member'], jobs: ['営業', '設計', '制作'], source: '架空会社 人事評価制度 v1', survey: false,
    chunks: ['評価配点は成果50点、業務遂行30点、共通貢献20点。共通貢献は他部署の案件を支援した実績と、社内の情報共有への貢献で評価する。'] },
  { id: 'f0000000-0000-4000-8000-000000000003', kind: 'survey_summary', title: '社員意識調査2026（架空）', summary: '社員意識調査2026（承認済み集計）：回答60人（対象80人）。1〜5の5段階で、高いほど肯定。設問は、上司への意見の聞き入れ、努力の評価、業務量、部門間の連携、意見の言いやすさ、仕事のやりがい、成長機会、会社の将来への期待。', roles: ['admin', 'manager', 'member'], jobs: [], source: '架空会社 社員意識調査 2026', survey: true,
    chunks: [] as string[] },
  { id: 'f0000000-0000-4000-8000-000000000004', kind: 'internal_regulation', title: '在宅勤務規程（架空）', summary: '在宅勤務は週2日まで（管理者向け資料）。', roles: ['admin'], jobs: [], source: '架空会社 規程', survey: false,
    chunks: ['在宅勤務は週2日までとし、申請は直属の上長の事前承認を得る。'] },
  { id: 'f0000000-0000-4000-8000-000000000005', kind: 'official_policy', title: '旧経営方針（架空）', summary: '重点施策は新規事業の売上拡大。旧方針の秘密本文。', roles: ['admin', 'manager', 'member'], jobs: [], source: '架空会社 旧経営方針', survey: false,
    chunks: ['旧方針の秘密本文: 重点施策は新規事業の売上拡大。'] },
];

// Fictional survey, 60 valid answers per question on a 1–5 scale where higher means agreement (direction confirmed).
const SURVEY_QUESTIONS: Array<{ question: string; dist: number[] }> = [
  { question: '上司は自分の意見を聞いてくれる', dist: [14, 12, 10, 14, 10] },
  { question: '自分の努力は正当に評価されている', dist: [10, 14, 12, 15, 9] },
  { question: '業務量は適切である', dist: [18, 16, 12, 9, 5] },
  { question: '部門間の連携は円滑である', dist: [12, 15, 14, 11, 8] },
  { question: '職場で安心して意見を言える', dist: [9, 13, 13, 16, 9] },
  { question: '自分の仕事にやりがいを感じている', dist: [6, 9, 13, 18, 14] },
  { question: '自分には成長の機会がある', dist: [8, 11, 14, 17, 10] },
  { question: '会社の将来に期待している', dist: [10, 12, 15, 14, 9] },
];

/** Builds the survey metrics and chunks with the same functions the import pipeline uses. */
async function buildSurveyFixture() {
  const { withSurveyDirection, buildSurveyAggregateChunk } = await import('@/lib/companyKnowledge/surveyAnalytics');
  const numericQuestions = SURVEY_QUESTIONS.map((item) => {
    const count = item.dist.reduce((sum, n) => sum + n, 0);
    const weighted = item.dist.reduce((sum, n, i) => sum + n * (i + 1), 0);
    return withSurveyDirection({
      question: item.question, count, mean: Number((weighted / count).toFixed(2)),
      scale: '5段階（1=そう思わない〜5=そう思う）', scaleMin: 1, scaleMax: 5,
      distribution: Object.fromEntries(item.dist.map((n, i) => [String(i + 1), n])),
      suggestedDirection: 'higher_positive',
    }, 'higher_positive', true);
  });
  const metrics = { dataRowCount: 60, freeTextQuestions: [], numericQuestions };
  const chunks = buildSurveyAggregateChunk({
    surveyName: '社員意識調査2026（架空）', periodFrom: '2026-03-01', periodUntil: '2026-03-15',
    surveyQuestions: SURVEY_QUESTIONS.map((item) => item.question), targetPopulation: '架空会社の全社員',
    populationCount: 80, responseCount: 60, usageScope: '全社傾向の把握', sourceLabel: '架空会社 社員意識調査 2026',
    metrics, generalizedTopics: '',
  });
  return { metrics: { metrics, generalizedTopics: '', excludedChunkKeys: [] as string[] }, chunks };
}

// Every employee may read company management information; these scenarios run as a general employee (member).
const SCENARIOS: Array<{ label: string; role: Role; variant: Variant; turns: string[] }> = [
  { label: 'm1-mvv', role: 'member', variant: 'confirmed', turns: ['当社の経営理念とMVVを教えてください。'] },
  { label: 'm2-finance', role: 'member', variant: 'confirmed', turns: ['当社の直近の売上と利益率、財務状況はどうなっていますか。'] },
  { label: 'm3-strategy', role: 'member', variant: 'confirmed', turns: ['当社の全社戦略を教えてください。'] },
  { label: 'm4-other-dept', role: 'member', variant: 'confirmed', turns: ['他部署は今どんな戦略や取り組みを進めていて、どこまで進んでいますか。'] },
  { label: 'm5-simulation', role: 'member', variant: 'confirmed', turns: ['業績シミュレーションでは、今後の売上と営業利益の見通しはどうなっていますか。'] },
  { label: 'm6-my-work', role: 'member', variant: 'confirmed', turns: ['私の仕事は全社戦略とどうつながっていますか。'] },
  { label: 'm7-draft', role: 'member', variant: 'draftOnly', turns: ['製造工程の自動化投資は、もう決まっているのでしょうか。'] },
  { label: 'v1-survey-boss', role: 'member', variant: 'confirmed', turns: ['上司に何を言っても聞いてもらえません。自分の伝え方が悪いのでしょうか。'] },
  { label: 'v2-survey-evaluation', role: 'member', variant: 'confirmed', turns: ['頑張っても正当に評価されていない気がします。'] },
];

function makeAdminDb(rolesByUser: Record<string, Role>) {
  let db: any = null;
  let dbReady: Promise<void> | null = null;
  const init = async () => {
    if (db) return;
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
      CREATE TABLE companies (id uuid PRIMARY KEY);
      CREATE TABLE user_company_profiles (company_id uuid NOT NULL, user_id uuid NOT NULL, job_title text, grade_label text,
        knowledge_target_verified_at timestamptz, position_category text, responsibilities text, consulting_style text, PRIMARY KEY (company_id, user_id));
      CREATE TABLE company_knowledge_items (
        id uuid PRIMARY KEY, company_id uuid NOT NULL, topic_key text NOT NULL, kind text NOT NULL, title text NOT NULL, summary text NOT NULL,
        version_no int NOT NULL DEFAULT 1, content_version int NOT NULL DEFAULT 1, effective_from date, effective_until date,
        expires_at timestamptz NOT NULL, source_label text NOT NULL, audience_roles text[] NOT NULL, target_job_titles text[] NOT NULL DEFAULT '{}',
        target_grades text[] NOT NULL DEFAULT '{}', survey_name text, survey_period_from date, survey_period_until date, survey_questions jsonb,
        target_population text, population_count int, response_count int, usage_scope text, survey_metrics jsonb,
        approval_status text NOT NULL, approved_at timestamptz, revoked_at timestamptz, approved_by uuid, created_by uuid, revoked_by uuid,
        CONSTRAINT company_knowledge_items_kind_check CHECK (kind IN ('official_policy','action_guidelines','evaluation_criteria','survey_summary','organization_assessment_summary','internal_regulation','other_internal_material')),
        CONSTRAINT company_knowledge_evaluation_target_check CHECK (kind <> 'evaluation_criteria' OR cardinality(target_job_titles) > 0 OR cardinality(target_grades) > 0 OR audience_roles = ARRAY['admin']::text[])
      );
      CREATE TABLE company_knowledge_item_chunks (
        id uuid PRIMARY KEY, company_id uuid NOT NULL, item_id uuid NOT NULL REFERENCES company_knowledge_items(id) ON DELETE CASCADE,
        chunk_no int NOT NULL DEFAULT 0, heading text NOT NULL, content text NOT NULL, source_ref text NOT NULL DEFAULT '',
        reviewed boolean NOT NULL DEFAULT false, auto_safety_status text NOT NULL DEFAULT 'pending', search_tokens text[] NOT NULL DEFAULT '{}'
      );
    `);
    const sqlPath = (name: string) => path.join(ROOT, 'supabase', 'migrations', name);
    await db.exec(fs.readFileSync(sqlPath('20261224000100_company_knowledge_employee_sharing.sql'), 'utf8'));
    await db.exec(fs.readFileSync(sqlPath('20261227000100_company_knowledge_values_guideline.sql'), 'utf8'));
    const { companyKnowledgeSearchTokens } = await import('@/lib/companyKnowledge/retriever');
    await db.query('INSERT INTO companies VALUES ($1)', [COMPANY]);
    for (const [userId] of Object.entries(rolesByUser)) {
      await db.query(
        `INSERT INTO user_company_profiles (company_id, user_id, job_title, grade_label, knowledge_target_verified_at, position_category, responsibilities, consulting_style)
         VALUES ($1,$2,'営業','G3', now(), '現場社員・専門職', '法人営業（架空）', '率直に話を聞いてほしい（架空）')`,
        [COMPANY, userId],
      );
    }
    const surveyFixture = await buildSurveyFixture();
    for (const [index, item] of KNOWLEDGE_ITEMS.entries()) {
      const survey = item.survey ? surveyFixture : null;
      await db.query(
        `INSERT INTO company_knowledge_items (id, company_id, topic_key, kind, title, summary, version_no, expires_at, source_label, audience_roles, target_job_titles,
           survey_name, survey_period_from, survey_period_until, survey_questions, target_population, population_count, response_count, usage_scope, survey_metrics, approval_status, approved_at)
         VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'approved', now())`,
        [item.id, COMPANY, `synthetic-${index + 1}`, item.kind, item.title, item.summary, new Date(Date.now() + 365 * 86400000), item.source,
          item.roles, item.jobs, survey ? '社員意識調査2026（架空）' : null, survey ? '2026-03-01' : null, survey ? '2026-03-15' : null,
          survey ? JSON.stringify(SURVEY_QUESTIONS.map((q) => q.question)) : null, survey ? '架空会社の全社員' : null, survey ? 80 : null, survey ? 60 : null,
          survey ? '全社傾向の把握' : null, survey ? JSON.stringify(survey.metrics) : null],
      );
      const chunks: Array<{ heading: string; content: string; sourceRef: string }> = survey
        ? survey.chunks
        : item.chunks.map((content) => ({ heading: '本文', content, sourceRef: 'synthetic' }));
      for (const [c, chunk] of chunks.entries()) {
        await db.query(
          `INSERT INTO company_knowledge_item_chunks (id, company_id, item_id, chunk_no, heading, content, reviewed, auto_safety_status, search_tokens, source_ref)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, true, 'safe', $6, $7)`,
          [COMPANY, item.id, c, chunk.heading, chunk.content, companyKnowledgeSearchTokens(chunk.content), chunk.sourceRef],
        );
      }
    }
  };
  const ready = () => (dbReady ??= init().catch((e: any) => { console.log('[harness] init error', e?.message, e?.position ?? ''); throw e; }));

  const DATE_COLS = /^(effective_|survey_period_)/u;
  const normalize = (row: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = v instanceof Date ? (DATE_COLS.test(k) ? v.toISOString().slice(0, 10) : v.toISOString()) : v;
    }
    return out;
  };
  const TABLES = new Set(['user_company_profiles', 'company_knowledge_items']);

  const adapter = {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let cols = '*';
      const where = () => (filters.length ? ` WHERE ${filters.map(([c], i) => `${c} = $${i + 1}`).join(' AND ')}` : '');
      const run = async (limit: number | null, single: boolean) => {
        if (!TABLES.has(table)) return single ? { data: null, error: null } : { data: [], error: null };
        await ready();
        let res: any;
        try { res = await db.query(`SELECT ${cols} FROM ${table}${where()}${limit ? ` LIMIT ${limit}` : ''}`, filters.map(([, v]) => v)); } catch (e: any) { console.log('[harness] db error table=' + table, e?.message); throw e; }
        const rows = res.rows.map((r: any) => normalize(r));
        return single ? { data: rows[0] ?? null, error: null } : { data: rows, error: null };
      };
      const chain: Record<string, unknown> = {
        select(c: string) { cols = c; return chain; },
        eq(c: string, v: unknown) { filters.push([c, v]); return chain; },
        order() { return chain; },
        in() { return chain; },
        gte() { return chain; },
        lte() { return chain; },
        then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) { return run(null, false).then(resolve, reject); },
        limit(n: number) { return run(n, false); },
        maybeSingle() { return run(1, true); },
        single() { return run(1, true); },
      };
      return chain;
    },
    async rpc(name: string, a: Record<string, unknown>) {
      if (name !== 'search_company_knowledge_chunks') return { data: [], error: null };
      await ready();
      let res: any;
      try { res = await db.query(
        'SELECT * FROM public.search_company_knowledge_chunks($1,$2,$3,$4,$5,$6::text[],$7)',
        [a.p_company_id, a.p_member_role, a.p_job_title, a.p_grade_label, a.p_target_verified, a.p_tokens, a.p_limit],
      ); } catch (e: any) { console.log('[harness] rpc error', e?.message); throw e; }
      return { data: res.rows.map((r: any) => normalize(r)), error: null };
    },
    __close: async () => { if (db) await db.close(); db = null; dbReady = null; },
  };
  return adapter;
}

function loadEnvKey() {
  if (process.env.OPENAI_API_KEY) return;
  for (const line of fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8').split(/\r?\n/u)) {
    const m = line.match(/^OPENAI_API_KEY=(.*)$/u);
    if (m) { process.env.OPENAI_API_KEY = m[1].replace(/^["']|["']$/gu, '').trim(); return; }
  }
}

function extractCompanyBlock(system: string): string {
  const start = system.indexOf('【会社固有情報（検索結果）】');
  if (start < 0) return '';
  const end = system.indexOf('【会社固有情報の回答ルール】', start);
  return system.slice(start, end > start ? end : start + 4000);
}
function passedTitles(block: string): string[] {
  return [...block.matchAll(/- (.+?)（関連度/gu)].map((m) => m[1]);
}
const STAGE_MARKERS = ['【会社の前提】', '戦略ストーリー', '下書き', '確定', 'MVV', '財務', '行動指針', '人事評価', '社員意識調査'];

describeLive('live consult route with synthetic company data', () => {
  beforeAll(() => {
    loadEnvKey();
    (globalThis as any).__lunaCalls = [];
    fs.mkdirSync(OUT_DIR, { recursive: true });
  });

  for (const scenario of SCENARIOS.filter((x) => !process.env.LUNA_ONLY || process.env.LUNA_ONLY.split(',').includes(x.label))) {
    it(`${scenario.label}: ${scenario.turns.join(' → ')}`, async () => {
      const userId = scenario.role === 'admin' ? ADMIN_USER : MEMBER_USER;
      const admin = makeAdminDb({ [MEMBER_USER]: 'member', [ADMIN_USER]: 'admin' });
      (getSupabaseAdmin as jest.Mock).mockReturnValue(admin);
      (getAuthUserIdFromBearer as jest.Mock).mockResolvedValue(userId);
      (resolveCompanyIdFromStrategyId as jest.Mock).mockResolvedValue(COMPANY);
      (requireMembership as jest.Mock).mockImplementation(async () => ({ userId, companyId: COMPANY, role: scenario.role, departmentId: null }));
      (getFullStrategyDataByStrategyId as jest.Mock).mockResolvedValue({ data: strategyFixture(scenario.variant), error: null });

      const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
      const turns: unknown[] = [];
      for (const [turnIndex, question] of scenario.turns.entries()) {
        history.push({ role: 'user', content: question });
        (globalThis as any).__lunaCalls.length = 0;
        const body = { userId, strategyId: STRATEGY, companyId: COMPANY, messages: history.slice() };
        const request = new NextRequest('http://localhost/api/ask-ceo-agent', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
          body: JSON.stringify(body),
        });
        const t0 = Date.now();
        const response = await POST(request);
        const totalMs = Date.now() - t0;
        const json = await response.json();
        const answer = String(json.content ?? json.error ?? '');
        history.push({ role: 'assistant', content: answer });

        const calls = (globalThis as any).__lunaCalls as any[];
        const answerCall = [...calls].reverse().find((c) => c.maxCompletionTokens === 6000) ?? calls[calls.length - 1];
        const intentCalls = calls.filter((c) => c !== answerCall);
        const system: string = answerCall?.system ?? '';
        const block = extractCompanyBlock(system);
        const offset = (at: number | undefined) => (at === undefined ? null : at - t0);
        turns.push({
          turn: turnIndex + 1,
          question,
          role: scenario.role,
          variant: scenario.variant,
          status: response.status,
          totalMs,
          // Offsets from the start of the request: when each Luna call began and ended (non-streaming responses).
          timeline: {
            calls: calls.map((c) => ({ purpose: c === answerCall ? 'answer' : 'other', startMs: offset(c.startAt), endMs: offset(c.startAt + c.ms), ms: c.ms })),
            answerStartMs: offset(answerCall?.startAt),
            answerEndMs: offset(answerCall ? answerCall.startAt + answerCall.ms : undefined),
          },
          intentCalls: intentCalls.map((c) => ({ ms: c.ms, maxCompletionTokens: c.maxCompletionTokens, usage: c.usage, content: c.content })),
          answerCall: answerCall ? { ms: answerCall.ms, usage: answerCall.usage, systemChars: system.length, system } : null,
          companyBlockChars: block.length,
          passedTitles: passedTitles(block),
          passedQuestions: [...new Set([...block.matchAll(/設問: (.+)/gu)].map((m) => m[1].trim()))],
          companyBlock: block,
          stageMarkers: STAGE_MARKERS.filter((m) => system.includes(m)),
          answer,
        });
        console.log(`[${scenario.label}] turn ${turnIndex + 1} status=${response.status} ms=${totalMs} passed=${passedTitles(block).length} answerChars=${answer.length}`);
      }
      fs.writeFileSync(path.join(OUT_DIR, `${scenario.label}.json`), JSON.stringify({ label: scenario.label, role: scenario.role, variant: scenario.variant, turns }, null, 2), 'utf8');
      await admin.__close();
    }, 240000);
  }
});

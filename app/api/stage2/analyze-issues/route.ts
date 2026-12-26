import { portfolioForStrategy } from '@/lib/stage1/businessPortfolio';
import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { openai } from '@/lib/openai';
import { getOpenAIModelParamsForProcess } from '@/lib/modelConfig';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership, assertMinRole } from '@/lib/server/rbacGuard';

const Text = z.string().max(12000).optional().default('');
const Input = z.object({
  strategyDataId: z.string().max(100).optional().default(''), companyId: z.string().uuid(),
  // The client-only scope fingerprint is full JSON. Let Zod strip it as an unknown key.
  ceoIntent: Text, mvv: z.record(z.string(), z.unknown()).optional().default({}),
  targets: z.array(z.unknown()).max(100).optional().default([]),
  confirmedYenYears: z.array(z.number().int()).optional().default([]),
  finance: z.array(z.unknown()).max(100).optional().default([]),
  issueBlocks: z.array(z.unknown()).max(30).optional().default([]),
  business: z.unknown().optional(), portfolio: z.unknown().optional(),
  swot: z.object({ strength: Text, weakness: Text, opportunity: Text, threat: Text }),
  otAnalysis: z.record(z.string(), z.unknown()).optional().default({}),
  priorIssues: z.array(z.object({ id: z.string().max(120), title: z.string().max(300) })).max(5).optional().default([]),
});

const Output = z.object({ issues: z.array(z.object({
  title: z.string(), content: z.string(), importance: z.string(), impact: z.string(),
  evidence: z.string(), crossSwot: z.string(), unknowns: z.string(), priority: z.number().int().min(1).max(5),

})).min(0).max(5) });

export async function POST(req: NextRequest) {
  try {
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    const parsed = Input.safeParse(await req.json());
    if (!parsed.success) {
      console.warn('[stage2/analyze-issues] invalid input', parsed.error.issues.map(({ path, code }) => ({ field: path.join('.'), code })));
      return NextResponse.json({ error: 'Invalid input', details: parsed.error.flatten() }, { status: 400 });
    }
    const input = parsed.data;
    const membership = await requireMembership(admin, userId, input.companyId);
    if (!membership) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    await assertMinRole(membership, 'manager');
    const params = getOpenAIModelParamsForProcess('stage2Draft');
    const { priorIssues, ...independentInput } = input;
    const otAnalysis = { ...input.otAnalysis };
    delete otAnalysis.analysisScopeFingerprint;
    const request = {
      ...params,
      reasoning_effort: 'medium' as const,
      response_format: { type: 'json_schema' as const, json_schema: { name: 'stage2_issues', strict: true, schema: {
        type: 'object', additionalProperties: false, required: ['issues'], properties: { issues: { type: 'array', maxItems: 5, items: {
          type: 'object', additionalProperties: false,
          required: ['title', 'content', 'importance', 'impact', 'evidence', 'crossSwot', 'unknowns', 'priority' ],
          properties: { title: { type: 'string' }, content: { type: 'string' }, importance: { type: 'string' }, impact: { type: 'string' }, evidence: { type: 'string' }, crossSwot: { type: 'string' }, unknowns: { type: 'string' }, priority: { type: 'integer', minimum: 1, maximum: 5 } },
        } } },
      } } },
      messages: [
        { role: 'system' as const, content: `あなたは経営課題を整理する戦略アナリストです。提供された社内情報、STAGE1情報、業績目標、外部分析候補と出典だけを使い、クロスSWOTから企業価値向上と目標達成に重要な課題・成長機会を最大5件抽出してください。根拠の薄い件数合わせは禁止です。未採用のO/T候補は仮説と明記し、採用済みSWOTや事実と混同しないでください。PEST（政策・制度、経済、社会・人口、技術）、5フォース（既存競合、新規参入、代替品、買い手、供給者）、顧客の未充足ニーズ・購買行動・購買基準の変化を入力に含まれる範囲で統合してください。クロスSWOTではSO（強み×機会）、ST（強み×脅威）、WO（弱み×機会）、WT（弱み×脅威）の4方向を検討し、関係の薄い組合せは出力しないでください。優先順位は財務の改善余地、事業との関連、目標への寄与、根拠の確かさで判断し、課題名や根拠に企業名・具体的な事業や数値を可能な範囲で結びつけて一般論を避けます。確定SWOTのO・Tは経営者が取り上げたい外部要因。候補一覧の未選択項目は重要な見落としがある場合の参考情報とする。各課題は全社の事業構成、既存事業の注力・維持・縮小・撤退、新たな事業領域、全社の資源配分の意思決定に結びつける。事業別の施策やプロジェクトは背景や仮説として扱う。priorityは1が最優先です。次の順で検討し、出力は指定された項目にまとめてください。
1. 全社の直近実績と目標の年度・単位・範囲を照合し、売上、営業利益の必要増減額、営業利益率の差（ポイント）から、現在の収益構造で何が達成を妨げるかを特定する。financeの金額はconfirmedYenYearsに含まれる年度だけ円として換算する。単位不明の金額同士を比較しない。同一年度・同一単位の売上と利益から利益率を計算できる。事業別の寄与額や将来予測は捏造しない。
gapScenarioがある場合は、既存事業の利益が横ばいで増収分だけで増益を賄う仮定の試算。増分営業利益率を全社利益率や新事業の実績と混同しない。既存事業悪化時の追加負担、既存事業の採算改善と新規事業の利益貢献の組合せを比べ、最も重要な意思決定を最上位の課題に反映し、impactに数値と前提を明記する。
2. 事業ごとに顧客、購買基準、PESTと5フォースを検討する。誰が価格・契約条件を決めるか、代替手段や参入障壁が粗利・顧客維持にどう影響するかを具体化する。地域や自社に当てはまる根拠のない業界動向は仮説とする。
3. 全社で共有する人材・設備・資金の制約、事業間での資源配分、未活用の強みから得られる新しい収益機会を比較する。個別の施策や調査は独立した経営課題にせず、上位課題に統合する。現行事業の延長と異なる顧客・用途への展開を比較し、強み、支払主体、収益の仕組みが説明できる仮説だけを残す。特定の情報提供やアンケートなど単独の検証施策はunknownsに置く。
4. titleは約25字の短い見出し。contentは経営者が決めるべきことと構造的な原因を平易な日本語で2文、100字以内を目安にする。importanceには優先順位の理由、impactには目標との差と利益への作用、evidenceには具体的な実績・出典、crossSwotには自社と外部環境のつながり、unknownsには判断を左右する未確認事項を簡潔に書く。同じ説明の反復は避ける。優先順に並べる。` },
        { role: 'user' as const, content: JSON.stringify({ ...independentInput, portfolio: portfolioForStrategy(independentInput.portfolio), otAnalysis, gapScenario: calculateGapScenario(input) }) },
      ],
    };
    const deadline = Date.now() + 45_000;
    const first = await openai.chat.completions.create(request, { timeout: 42_000, maxRetries: 0 });
    let output = readIssueOutput(first);
    const remaining = deadline - Date.now();
    if (!output.ok && output.stage !== 'refused' && remaining >= 10_000) {
      console.warn('[stage2/analyze-issues] retrying', { stage: output.stage });
      const retry = await openai.chat.completions.create(
        { ...request, reasoning_effort: 'low' as const },
        { timeout: remaining, maxRetries: 0 }
      );
      output = readIssueOutput(retry);
    }
    if (!output.ok) {
      console.warn('[stage2/analyze-issues] response rejected', { stage: output.stage });
      return NextResponse.json({ error: 'AIの経営課題分析を読み取れませんでした。時間をおいて再度お試しください。', stage: output.stage }, { status: 502 });
    }
    const canonical = (s: string) => s.normalize('NFKC').trim().toLowerCase();
    const priorIds = new Set(priorIssues.map(issue => issue.id));
    const assignedIds = new Set<string>();
    const issues = output.data.issues.map((issue, index) => {
      const stableTitle = issue.title.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 72);
      const previous = priorIssues.find(row => canonical(row.title) === canonical(issue.title) && !assignedIds.has(row.id));
      const stem = `issue-${stableTitle || 'untitled'}-${index + 1}`;
      let id = previous?.id ?? stem;
      let suffix = 0;
      while (!previous && (priorIds.has(id) || assignedIds.has(id))) id = stem + '-' + (++suffix);
      assignedIds.add(id);
      return { ...issue, id };
    });
    return NextResponse.json({ issues, generatedAt: new Date().toISOString() });
  } catch (error) {
    console.error('[stage2/analyze-issues] failed', error);
    return NextResponse.json({ error: '経営課題の分析に失敗しました。時間をおいて再度お試しください。' }, { status: 500 });
  }
}

function readIssueOutput(completion: { choices: { finish_reason?: string; message: { content: string | null; refusal?: string | null } }[] }):
  { ok: true; data: z.infer<typeof Output> } | { ok: false; stage: string } {
  const choice = completion.choices[0];
  if (choice?.message.refusal || choice?.finish_reason === 'content_filter') return { ok: false, stage: 'refused' };
  if (choice?.finish_reason === 'length') return { ok: false, stage: 'output-length' };
  const raw = choice?.message.content?.trim();
  if (!raw) return { ok: false, stage: 'empty-output' };
  try {
    const result = Output.safeParse(JSON.parse(raw));
    return result.success ? { ok: true, data: result.data } : { ok: false, stage: 'invalid-output' };
  } catch {
    return { ok: false, stage: 'invalid-json' };
  }
}

function calculateGapScenario(input: z.infer<typeof Input>) {
  const pl = z.object({ year: z.number(), revenue: z.number(), operatingIncome: z.number() });
  const target = z.object({ label: z.string(), unit: z.string(), base: z.number(), dueYear: z.number() });
  const latest = input.finance.map(row => z.object({ year: z.number() }).passthrough().safeParse(row))
    .flatMap(r => r.success ? [r.data] : []).sort((a, b) => b.year - a.year)[0];
  const parsed = pl.safeParse(latest);
  if (!parsed.success || !input.confirmedYenYears.includes(parsed.data.year)) return;
  const actual = parsed.data;
  const goals = input.targets.map(row => target.safeParse(row)).flatMap(r => r.success ? [r.data] : []);
  const sales = goals.filter(g => /^(売上高|売上)$/.test(g.label.trim()));
  const profits = goals.filter(g => g.label.trim() === '営業利益');
  if (sales.length !== 1 || profits.length !== 1 || sales[0].dueYear !== profits[0].dueYear || sales[0].dueYear <= actual.year) return;
  const units: Record<string, number> = { 円: 1, 千円: 1000, 万円: 10000, 百万円: 1000000, 億円: 100000000 };
  const revenueDeltaYen = sales[0].base * units[sales[0].unit.trim()] - actual.revenue;
  const profitDeltaYen = profits[0].base * units[profits[0].unit.trim()] - actual.operatingIncome;
  if (!(revenueDeltaYen > 0 && profitDeltaYen > 0)) return;
  return { actualYear: actual.year, targetYear: sales[0].dueYear, revenueDeltaYen, profitDeltaYen,
    incrementalOperatingMarginPct: Number((100 * profitDeltaYen / revenueDeltaYen).toFixed(1)) };
}

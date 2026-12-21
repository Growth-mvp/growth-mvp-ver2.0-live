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
  priorId: z.string().nullable(),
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
    const params = getOpenAIModelParamsForProcess('stage2Draft', { temperature: 0.15 });
    const otAnalysis = { ...input.otAnalysis };
    delete otAnalysis.analysisScopeFingerprint;
    const completion = await openai.chat.completions.create({
      ...params,
      response_format: { type: 'json_schema', json_schema: { name: 'stage2_issues', strict: true, schema: {
        type: 'object', additionalProperties: false, required: ['issues'], properties: { issues: { type: 'array', maxItems: 5, items: {
          type: 'object', additionalProperties: false,
          required: ['title', 'content', 'importance', 'impact', 'evidence', 'crossSwot', 'unknowns', 'priority', 'priorId'],
          properties: { title: { type: 'string' }, content: { type: 'string' }, importance: { type: 'string' }, impact: { type: 'string' }, evidence: { type: 'string' }, crossSwot: { type: 'string' }, unknowns: { type: 'string' }, priority: { type: 'integer', minimum: 1, maximum: 5 }, priorId: { type: ['string', 'null'] } },
        } } },
      } } },
      messages: [
        { role: 'system', content: `あなたは経営課題を整理する戦略アナリストです。提供された社内情報、STAGE1情報、業績目標、外部分析候補と出典だけを使い、クロスSWOTから企業価値向上と目標達成に重要な課題・成長機会を最大5件抽出してください。根拠の薄い件数合わせは禁止です。未採用のO/T候補は仮説と明記し、採用済みSWOTや事実と混同しないでください。PEST（政策・制度、経済、社会・人口、技術）、5フォース（既存競合、新規参入、代替品、買い手、供給者）、顧客の未充足ニーズ・購買行動・購買基準の変化を入力に含まれる範囲で統合してください。クロスSWOTではSO（強み×機会）、ST（強み×脅威）、WO（弱み×機会）、WT（弱み×脅威）の4方向を検討し、関係の薄い組合せは出力しないでください。優先順位は財務の改善余地、事業との関連、目標への寄与、根拠の確かさで判断し、課題名や根拠に企業名・具体的な事業や数値を可能な範囲で結びつけて一般論を避けます。priorIssuesと実質同一の課題には同じpriorIdを返し、異なる課題にそのIDを割り当てないでください。新規課題はpriorIdをnullにしてください。priorityは1が最優先です。次の順で検討し、出力は指定された項目にまとめてください。
1. 全社の直近実績と目標の年度・単位・範囲を照合し、売上、営業利益の必要増減額、営業利益率の差（ポイント）から、現在の収益構造で何が達成を妨げるかを特定する。financeの金額はconfirmedYenYearsに含まれる年度だけ円として換算する。単位不明の金額同士を比較しない。同一年度・同一単位の売上と利益から利益率を計算できる。事業別の寄与額や将来予測は捏造しない。
2. 事業ごとに顧客、購買基準、PESTと5フォースを検討する。誰が価格・契約条件を決めるか、代替手段や参入障壁が粗利・顧客維持にどう影響するかを具体化する。地域や自社に当てはまる根拠のない業界動向は仮説とする。
3. 全社で共有する人材・設備・資金の制約、事業間での資源配分、未活用の強みから得られる新しい収益機会を比較する。個別の施策や調査は独立した経営課題にせず、上位課題に統合する。成長機会の列挙や件数合わせは不要。
4. titleは約25字の短い見出し。contentは経営者が決めるべきことと構造的な原因を平易な日本語で2文、100字以内を目安にする。importanceには優先順位の理由、impactには目標との差と利益への作用、evidenceには具体的な実績・出典、crossSwotには自社と外部環境のつながり、unknownsには判断を左右する未確認事項を簡潔に書く。同じ説明の反復は避ける。優先順に並べる。` },
        { role: 'user', content: JSON.stringify({ ...input, otAnalysis }) },
      ],
    });
    const raw = completion.choices[0]?.message?.content;
    if (!raw) return NextResponse.json({ error: 'AI returned no result' }, { status: 502 });
    const result = Output.safeParse(JSON.parse(raw));
    if (!result.success) return NextResponse.json({ error: 'Invalid AI output' }, { status: 502 });
    const priorIds = new Set(input.priorIssues.map((issue) => issue.id));
    const assignedIds = new Set<string>();
    const issues = result.data.issues.map((issue, index) => {
      const stableTitle = issue.title.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 72);
      const { priorId, ...rest } = issue;
      const reusableId = priorId && priorIds.has(priorId) && !assignedIds.has(priorId) ? priorId : null;
      const id = reusableId ?? `issue-${stableTitle || 'untitled'}-${index + 1}`;
      assignedIds.add(id);
      return { ...rest, id };
    });
    return NextResponse.json({ issues, generatedAt: new Date().toISOString() });
  } catch (error) {
    console.error('[stage2/analyze-issues] failed', error);
    return NextResponse.json({ error: '経営課題の分析に失敗しました。時間をおいて再度お試しください。' }, { status: 500 });
  }
}

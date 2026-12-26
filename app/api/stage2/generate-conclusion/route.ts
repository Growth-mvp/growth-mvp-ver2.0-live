import { STRATEGY } from '@/lib/stage2/strategyPrinciples';
/* eslint-disable @typescript-eslint/no-explicit-any */
import { splitStage2Answers } from '@/lib/stage2/inputProvenance';
import 'server-only';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { openai } from '@/lib/openai';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership, assertMinRole } from '@/lib/server/rbacGuard';
import { logAuditEvent, extractAuditMetadata } from '@/lib/server/auditLog';
import { getOpenAIModelParamsForProcess } from '@/lib/modelConfig';
import { createStoryFingerprint } from '@/lib/utils/storyFingerprint';
import crypto from 'crypto';

/* =========================
 * Utils（必要最小限）
 * =======================*/
function sanitize(text: unknown, max = 4000): string {
  const s = text == null ? '' : typeof text === 'string' ? text : String(text);
  return s.replace(/\u0000/g, '').replace(/\s+$/g, '').slice(0, max);
}

function asArray<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function asText(v: unknown, max = 4000): string {
  return sanitize(v, max).trim();
}

function normalizeNewlines(s = ''): string {
  return s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}


/** 採用4章を優先順位で決定 */
function getAdoptedStory(strategyData: any): any[] {
  if (strategyData.final_story_final?.length > 0) return strategyData.final_story_final;
  if (strategyData.final_story_edited?.length > 0) return strategyData.final_story_edited;
  if (strategyData.final_story_draft?.length > 0) return strategyData.final_story_draft;
  return [];
}

/** 12問回答を整形 */
function formatAnswersForConclusion(answers12: unknown): string {
  const arr = asArray<Record<string, unknown>>(answers12);
  const formatted = arr
    .filter((a) => a.question && a.answer)
    .map((a) => {
      const q = asText(a.question as string, 150);
      const ans = asText(a.answer as string, 300);
      return `Q: ${q}\nA: ${ans}`;
    })
    .filter(Boolean);

  return formatted.length ? formatted.join('\n\n') : '';
}

/** deepDive回答を整形 */
function formatDeepDiveForConclusion(answers12: unknown): string {
  const arr = asArray<Record<string, unknown>>(answers12);
  const deepDives = arr
    .filter((a) => a.deepDive && typeof a.deepDive === 'object')
    .map((a) => {
      const dd = a.deepDive as Record<string, unknown>;
      const ddQ = asText(dd.question as string, 120);
      const ddAns = asText((dd.appliedAnswer || dd.answer) as string, 300);
      return ddQ && ddAns ? `Q: ${ddQ}\nA: ${ddAns}` : '';
    })
    .filter(Boolean);

  return deepDives.length ? deepDives.join('\n\n') : '';
}

/** 4章サマリーを作成 */
function buildStorySummary(adoptedStory: any[]): string {
  return adoptedStory
    .filter((ch) => ch.title && ch.body)
    .map((ch) => {
      const title = asText(ch.title, 150);
      const bodyPreview = asText(ch.body, 500).split('\n')[0];
      return `【${title}】${bodyPreview}`;
    })
    .join('\n');
}

export async function POST(req: NextRequest) {
  const requestId = crypto.randomUUID().slice(0, 8);

  try {
    // ★ STEP 1: 認証
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    // ★ STEP 2: 入力バリデーション
    const body = await req.json();
    const strategyDataId = body?.strategyDataId;
    const expectedRevision = body?.expectedRevision;

    if (typeof strategyDataId !== 'string' || !strategyDataId.trim()) {
      return NextResponse.json(
        { error: 'strategyDataId is required and must be a string' },
        { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    if (!Number.isInteger(expectedRevision)) {
      return NextResponse.json(
        { error: 'expectedRevision is required and must be an integer' },
        { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    // ★ STEP 3: strategy_data を取得 & companyId確定
    const { data: strategyData, error: fetchError } = await admin
      .from('strategy_data')
      .select(
        'id, company_id, revision, final_story_draft, final_story_edited, final_story_final, answers12'
      )
      .eq('id', strategyDataId)
      .maybeSingle();

    if (fetchError || !strategyData) {
      console.error('[stage2/generate-conclusion] strategy_data fetch failed:', fetchError);
      return NextResponse.json(
        { error: 'Strategy data not found' },
        { status: 404, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    const companyId = strategyData.company_id as string;

    if (strategyData.revision !== expectedRevision) {
      return NextResponse.json(
        { error: 'REVISION_CONFLICT', currentRevision: strategyData.revision },
        { status: 409, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    // ★ STEP 4: 権限チェック
    const membership = companyId ? await requireMembership(admin, userId, companyId) : null;
    if (!membership) {
      return NextResponse.json(
        { error: 'Access denied' },
        { status: 403, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }
    try {
      await assertMinRole(membership, 'manager');
    } catch {
      return NextResponse.json(
        { error: 'Access denied' },
        { status: 403, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    // ★ STEP 5: 採用4章を決定 & story_fingerprint生成
    const adoptedStory = getAdoptedStory(strategyData);
    if (!adoptedStory || adoptedStory.length === 0) {
      return NextResponse.json(
        { error: 'No story available for conclusion generation' },
        { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    const storyFingerprint = createStoryFingerprint(adoptedStory);
    console.log('[stage2/generate-conclusion] story fingerprint generated:', storyFingerprint.slice(0, 8));

    // ★ STEP 6: 12問・deepDive・4章サマリーを整形
    const { human } = splitStage2Answers(strategyData.answers12);
    const answersText = formatAnswersForConclusion(human);
    const deepDiveText = formatDeepDiveForConclusion(human);
    const storySummary = buildStorySummary(adoptedStory);

    // ★ STEP 7: 採用4章全文を作成（最大12000字）
    const fullStoryText = adoptedStory
      .filter((ch) => ch.body)
      .map((ch) => {
        const title = asText(ch.title, 200);
        const body = asText(ch.body, 3000);
        return `【${title}】\n${body}`;
      })
      .join('\n\n');

    // ★ STEP 8: OpenAI呼び出し
    const systemPrompt = [
      STRATEGY,
      '確定済みの4章本文と12問回答から、ストーリー全体を統合する短い「結論」を作成してください。',
      '本文と同じ自然な「だ・である」調で書く。冒頭で会社が何を優先し、何を変えると決めたかを言い切る。判断が仮説ならその範囲を示す。',
      'その選択が今必要な理由と、顧客が当社を選ぶ理由をつなげ、経営と部門が共有する判断軸で締めくくる。',
      '現場社員にも一読で伝わる平易な言葉を使い、読み手が「なぜ変えるのか」「会社は何を優先するのか」を説明できる結論にする。部門の最初の行動は4章に入力が示す場合だけ短くつなぎ、本文にない担当や決定を作らない。',
      '事実・施策・目標の要約を並べず、中心となる判断とその理由が一読で伝わる文章にする。本文にない事実や決定は加えない。',
      '出力は短い結論テキストのみ（2～3段落、400字程度）。',
    ].join('\n');

    const userPrompt = [
      '【確定済み4章全文】',
      sanitize(fullStoryText, 12000),
      '',
      '【12問回答（経営意思の根拠）】',
      sanitize(answersText, 1500),
      '',
      ...(deepDiveText ? [
        '【AI深掘り回答】',
        sanitize(deepDiveText, 800),
        ''
      ] : []),
      '上記から短い結論を作成してください。',
    ].join('\n');

    const params = getOpenAIModelParamsForProcess('stage2Conclusion');
    const chatParams = {
      ...params,
      model: params.model,
      messages: [
        { role: 'system' as const, content: systemPrompt },
        { role: 'user' as const, content: userPrompt },
      ],
      max_completion_tokens: 600,
    };

    const response = await openai.chat.completions.create(chatParams);
    const conclusion = sanitize(response.choices[0]?.message?.content || '', 600).trim();

    if (!conclusion || conclusion.length < 20) {
      console.warn('[stage2/generate-conclusion] conclusion too short or empty');
      return NextResponse.json(
        { error: 'Conclusion generation failed: output too short' },
        { status: 500, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    console.log('[stage2/generate-conclusion] conclusion generated:', {
      length: conclusion.length,
      preview: conclusion.substring(0, 80),
    });

    // ★ STEP 9: final_story_conclusion に保存（失敗時はAPIエラー）
    const conclusionPayload = {
      conclusion,
      generated_at: new Date().toISOString(),
      source: 'ai' as const,
      story_fingerprint: storyFingerprint,
    };

    // 更新も revision 条件付きにする。UPDATE でトリガーが revision を進めるため、画面の保存基準と食い違わないことを保証する
    const { data: savedRow, error: saveError } = await admin
      .from('strategy_data')
      .update({ final_story_conclusion: conclusionPayload })
      .eq('id', strategyDataId)
      .eq('company_id', companyId)
      .eq('revision', expectedRevision)
      .select('revision')
      .maybeSingle();

    console.log('[stage2/generate-conclusion] DB save result:', {
      saveError: saveError ? saveError.message : null,
      revision: savedRow?.revision ?? null,
      conclusionPayload,
    });

    if (saveError) {
      console.error('[stage2/generate-conclusion] DB save failed:', saveError.message);
      // ★ 重要: AI生成成功後のDB保存失敗はAPIエラー扱い
      return NextResponse.json(
        { error: 'Conclusion save failed', detail: saveError.message },
        { status: 500, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    if (!savedRow || typeof savedRow.revision !== 'number') {
      return NextResponse.json(
        { error: 'REVISION_CONFLICT' },
        { status: 409, headers: { 'content-type': 'application/json; charset=utf-8' } }
      );
    }

    console.log('[stage2/generate-conclusion] conclusion saved successfully');

    // ★ STEP 10: 監査ログ
    try {
      await logAuditEvent({
        companyId,
        actorUserId: userId,
        action: 'stage2_generate_conclusion',
        targetType: 'strategy_data',
        metadata: {
          strategyDataId: strategyDataId.slice(0, 8),
          conclusionLength: conclusion.length,
          hasDeepDive: deepDiveText.length > 0,
          storyFingerprint: storyFingerprint.slice(0, 8),
        },
        ...extractAuditMetadata(req),
      });
    } catch (auditErr) {
      console.warn('[stage2/generate-conclusion] audit log failed (non-blocking):', auditErr);
    }

    // ★ STEP 11: 応答
    return NextResponse.json(
      {
        conclusion,
        generated_at: conclusionPayload.generated_at,
        source: 'ai',
        story_fingerprint: storyFingerprint,
        revision: savedRow.revision,
      },
      {
        status: 200,
        headers: {
          'cache-control': 'no-store',
          'content-type': 'application/json; charset=utf-8',
        },
      }
    );
  } catch (error: any) {
    console.error(
      '[stage2/generate-conclusion] ❌ error:',
      error instanceof Error ? {
        message: error.message,
        stack: error.stack,
      } : error
    );
    return NextResponse.json(
      { error: 'Conclusion generation failed', detail: String(error) },
      {
        status: 500,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      }
    );
  }
}

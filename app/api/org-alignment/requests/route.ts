// POST /api/org-alignment/requests
// 本人が確認した内容を、投稿と依頼として1つの処理で保存する（送信前の下書きは保存しない）。
// 同じ再送キーの再送は、投稿も依頼も増やさず既存の依頼を返す。

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse, NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { mapRequestRpcError } from '@/utils/supabase/org-alignment-requests-server';

const MAX_TEXT = 2000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Body = {
  companyId?: unknown;
  clientKey?: unknown;
  visibilityMode?: unknown;
  summary?: unknown;
  intake?: unknown;
  aiResult?: unknown;
  requesterName?: unknown;
  requesterDepartment?: unknown;
  savedCaseId?: unknown;
};

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > max) return null;
  return trimmed;
}

// すり合わせ文は管理者への依頼データに含めない（クライアントの送信内容に依存せず、サーバーで必ず除く）
function withoutAlignmentDraft(aiResult: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(aiResult).filter(([key]) => key !== 'alignmentDraft'));
}

export async function POST(req: NextRequest) {
  try {
    const admin = getSupabaseAdmin();

    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) {
      return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }

    const body = (await req.json().catch(() => null)) as Body | null;
    if (!body) {
      return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
    }

    const companyId = typeof body.companyId === 'string' && UUID_RE.test(body.companyId) ? body.companyId : null;
    const clientKey = typeof body.clientKey === 'string' && body.clientKey.length >= 8 && body.clientKey.length <= 100 ? body.clientKey : null;
    const visibilityMode = body.visibilityMode === 'anonymous' || body.visibilityMode === 'named' ? body.visibilityMode : null;
    const summary = text(body.summary, MAX_TEXT);
    const requesterName = body.visibilityMode === 'named' ? text(body.requesterName, 120) : null;
    const requesterDepartment = body.visibilityMode === 'named' ? text(body.requesterDepartment, 120) : null;
    if (body.visibilityMode === 'named' && ((typeof body.requesterName === 'string' && requesterName === null) || (typeof body.requesterDepartment === 'string' && requesterDepartment === null))) return NextResponse.json({ error: '氏名・所属部署はそれぞれ120文字以内で入力してください。' }, { status: 400 });
    const intake = (body.intake && typeof body.intake === 'object' ? body.intake : null) as Record<string, unknown> | null;
    const situationText = intake ? text(intake.situationText, MAX_TEXT) : null;

    if (!companyId || !clientKey || !visibilityMode || !summary || !situationText || !body.aiResult || typeof body.aiResult !== 'object') {
      return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    }

    const caseFields = {
      situationText,
      myRecognitionText: text(intake?.myRecognitionText, MAX_TEXT) ?? '',
      idealText: text(intake?.idealText, MAX_TEXT) ?? '',
      expectationText: text(intake?.expectationText, MAX_TEXT) ?? '',
      counterpartyType: text(intake?.counterpartyType, 100) || 'unknown',
      counterpartyDetail: text(intake?.counterpartyDetail, MAX_TEXT),
      aiResult: withoutAlignmentDraft(body.aiResult),
      savedCaseId: typeof body.savedCaseId === 'string' && UUID_RE.test(body.savedCaseId) ? body.savedCaseId : null,
    };

    const { data, error } = await admin.rpc('org_alignment_create_request', {
      p_actor: userId,
      p_company: companyId,
      p_case: caseFields,
      p_visibility: visibilityMode,
      p_summary: summary,
      p_client_key: clientKey,
      p_requester_name: requesterName,
      p_requester_department: requesterDepartment,
    });

    if (error) {
      const mapped = mapRequestRpcError(error);
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }

    const result = data as { requestId: string; caseId: string; duplicate: boolean };
    return NextResponse.json(
      { ok: true, requestId: result.requestId, caseId: result.caseId, duplicate: result.duplicate },
      { status: result.duplicate ? 200 : 201 },
    );
  } catch (err: any) {
    console.error('[requests/create] Exception:', err?.name ?? 'unknown');
    return NextResponse.json({ error: 'internal_server_error' }, { status: 500 });
  }
}

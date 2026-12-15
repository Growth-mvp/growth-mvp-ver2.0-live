import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRAFT_KEYS = ['facts', 'criteria', 'evidence', 'agreement'] as const;

function text(value: unknown, max = 10000): string | null {
  return typeof value === 'string' && value.length <= max ? value : null;
}

export async function POST(req: NextRequest) {
  try {
    const admin = getSupabaseAdmin();
    const userId = await getAuthUserIdFromBearer(admin, req);
    if (!userId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    const companyId = typeof body?.companyId === 'string' && UUID_RE.test(body.companyId) ? body.companyId : null;
    const caseId = body?.caseId === null || body?.caseId === undefined
      ? null
      : typeof body.caseId === 'string' && UUID_RE.test(body.caseId) ? body.caseId : undefined;
    const intake = body?.intake as Record<string, unknown> | undefined;
    const result = body?.aiResult as Record<string, unknown> | undefined;
    const draft = body?.draft as Record<string, unknown> | undefined;

    if (!companyId || caseId === undefined || !intake || !result || !draft
      || !text(intake.situationText, 2000)?.trim()
      || !DRAFT_KEYS.every((key) => typeof draft[key] === 'string' && (draft[key] as string).length <= 10000)) {
      return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    }

    const caseData = {
      situationText: text(intake.situationText, 2000),
      myRecognitionText: text(intake.myRecognitionText, 2000) ?? '',
      idealText: text(intake.idealText, 2000) ?? '',
      expectationText: text(intake.expectationText, 2000) ?? '',
      counterpartyType: text(intake.counterpartyType, 100) ?? 'unknown',
      counterpartyDetail: text(intake.counterpartyDetail, 2000),
      aiResult: Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'alignmentDraft')),
    };
    const cleanDraft = Object.fromEntries(DRAFT_KEYS.map((key) => [key, draft[key]]));
    const { data, error } = await admin.rpc('org_alignment_save_private_draft', {
      p_actor: userId,
      p_company: companyId,
      p_case_id: caseId,
      p_case: caseData,
      p_draft: cleanDraft,
    });
    if (error) {
      console.error('[org-alignment/drafts] save failed:', error.code);
      return NextResponse.json({ error: '下書きを保存できませんでした。時間をおいて再度お試しください。' }, { status: 400 });
    }
    return NextResponse.json({ ok: true, caseId: data });
  } catch (error) {
    console.error('[org-alignment/drafts] exception:', error instanceof Error ? error.name : 'unknown');
    return NextResponse.json({ error: 'internal_server_error' }, { status: 500 });
  }
}

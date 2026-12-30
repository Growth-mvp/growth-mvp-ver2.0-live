/* 非上場企業の公開情報（公式サイトなど）から基本情報の候補を作る。保存はしない。送るのは会社名だけ。 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { collectSite,siteUrl } from '@/lib/autofill/officialSite';
import OpenAI from 'openai';
import { NextResponse } from 'next/server';
import { logAuditEvent } from '@/lib/server/auditLog';
import { authorizeAutofill, isId } from '@/lib/autofill/serverGuard';
import { searchPublicCompanyProfile } from '@/lib/autofill/publicSearch';
import { buildWebProfileCandidate } from '@/lib/autofill/publicCandidate';

type Body = { companyId?: unknown; strategyId?: unknown; name?: unknown;officialUrl?:unknown };

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as Body | null;
  if (
    !body ||
    !isId(body.companyId) ||
    !isId(body.strategyId) ||
    typeof body.name !== 'string' ||
    body.name.trim().length < 2 ||
    body.name.length > 100
  ) {
    return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
  }
  const guard = await authorizeAutofill(req, body.companyId, body.strategyId);
  if (!guard.ok) return guard.response;

  const name = body.name.trim();
  if(typeof body.officialUrl==='string' && body.officialUrl) {
    try{siteUrl(body.officialUrl);}catch{return NextResponse.json({error:'invalid_url'},{status:400});}
    const candidate=await collectSite(name,body.officialUrl,req.signal).catch(()=>null);
    if(candidate) return NextResponse.json({status:'FOUND',candidate,fetchedAt:new Date().toISOString()});
  }
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return NextResponse.json({ error: 'web_search_not_configured' }, { status: 503 });

  const search = await searchPublicCompanyProfile(new OpenAI({ apiKey }), name,undefined,undefined,typeof body.officialUrl==='string'?body.officialUrl:undefined);
  await logAuditEvent({
    companyId: guard.auth.companyId,
    actorUserId: guard.auth.userId,
    action: 'STAGE1_AUTOFILL_WEB',
    targetType: 'public_web',
    targetId: null,
    metadata: { searchStatus: search.status, factCount: search.facts.length },
  });

  if (search.status === 'timeout') return NextResponse.json({ status: 'SEARCH_TIMEOUT' });
  if (search.status === 'failed') return NextResponse.json({ status: 'SEARCH_FAILED' });
  if (search.status === 'no_results') return NextResponse.json({ status: 'NOT_FOUND' });

  const built = buildWebProfileCandidate({ query: name, facts: search.facts, confirmedOn: search.confirmedOn });
  if (built.status !== 'FOUND') return NextResponse.json({ status: 'NOT_CONFIRMED', message: built.message });
  const source=built.candidate.profile.fields.companyName?.source;
  const site=!body.officialUrl && source?.source==='WEB' ? await collectSite(name,source.url,req.signal).catch(()=>null):null;
  return NextResponse.json({ status: 'FOUND', candidate: site??built.candidate, fetchedAt: new Date().toISOString() });
}

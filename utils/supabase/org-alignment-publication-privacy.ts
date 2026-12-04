import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

export class PublicationPrivacyError extends Error {}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
}

export async function checkPublicationText(admin: SupabaseClient, text: string, ids: string[]) {
  const normalized = normalize(text);
  const identities = await Promise.all([...new Set(ids)].map(async (id) => {
    const { data, error } = await admin.auth.admin.getUserById(id);
    if (error || !data?.user) throw new Error('identity_lookup_failed');
    const { user_metadata, email } = data.user;
    const tokens = [id, email, user_metadata?.name, user_metadata?.full_name]
      .filter((value): value is string => typeof value === 'string' && !!value.trim());
    if (tokens.length < 2) throw new Error('identity_lookup_failed');
    return tokens;
  }));
  if (identities.flat().some((token) => normalized.includes(normalize(token)))) {
    throw new PublicationPrivacyError('依頼者・投稿者を特定できる情報が含まれています。削除してから公開してください。');
  }
}

export async function requestPublicationIds(admin: SupabaseClient, companyId: string, requestId: string): Promise<string[]> {
  const { data: request, error } = await admin.from('org_alignment_requests')
    .select('case_id, requested_by, org_alignment_cases!inner(created_by)')
    .eq('company_id', companyId).eq('id', requestId).maybeSingle();
  if (error || !request) throw new Error('source_request_lookup_failed');
  const joinedCase = request.org_alignment_cases as unknown as { created_by: string | null } | null;
  const [owner, requester] = await Promise.all([
    admin.from('org_alignment_case_owners').select('user_id').eq('case_id', request.case_id).maybeSingle(),
    admin.from('org_alignment_request_requesters').select('user_id').eq('request_id', requestId).maybeSingle(),
  ]);
  const ownerId = owner.data?.user_id || joinedCase?.created_by;
  const requesterId = requester.data?.user_id || request.requested_by;
  if (owner.error || requester.error || !ownerId || !requesterId) throw new Error('source_identity_lookup_failed');
  return [ownerId, requesterId];
}

/** 手動で作る論点では、会社内の組織変革投稿に関係した人を公開前照合の対象にする。 */
export async function companyPublicationIds(admin: SupabaseClient, companyId: string): Promise<string[]> {
  const [casesResult, requestsResult] = await Promise.all([
    admin.from('org_alignment_cases').select('id, created_by').eq('company_id', companyId),
    admin.from('org_alignment_requests').select('id, case_id, requested_by').eq('company_id', companyId),
  ]);
  if (casesResult.error || requestsResult.error) throw new Error('company_source_lookup_failed');

  const caseIds = (casesResult.data ?? []).map((row) => row.id);
  const requestIds = (requestsResult.data ?? []).map((row) => row.id);
  let ownerIds: string[] = [];
  let requesterIds: string[] = [];
  if (caseIds.length) {
    const { data, error } = await admin.from('org_alignment_case_owners')
      .select('user_id').in('case_id', caseIds);
    if (error) throw new Error('company_source_identity_lookup_failed');
    ownerIds = (data ?? []).map((row) => row.user_id);
  }
  if (requestIds.length) {
    const { data, error } = await admin.from('org_alignment_request_requesters')
      .select('user_id').in('request_id', requestIds);
    if (error) throw new Error('company_source_identity_lookup_failed');
    requesterIds = (data ?? []).map((row) => row.user_id);
  }

  return [...new Set([
    ...(casesResult.data ?? []).map((row) => row.created_by),
    ...ownerIds,
    ...(requestsResult.data ?? []).map((row) => row.requested_by),
    ...requesterIds,
  ].filter((id): id is string => typeof id === 'string' && !!id))];
}

export async function insightPublicationIds(admin: SupabaseClient, insightId: string, insightKey?: string): Promise<string[]> {
  let query = admin.from('org_alignment_insight_sources')
    .select('case_id, org_alignment_cases!inner(created_by)')
    .eq('insight_id', insightId);
  if (insightKey) query = query.eq('insight_key', insightKey);
  const { data, error } = await query;
  if (error || !data?.length) throw new Error('source_cases_lookup_failed');

  const { data: owners, error: ownersError } = await admin.from('org_alignment_case_owners')
    .select('case_id, user_id').in('case_id', data.map((r) => r.case_id));
  if (ownersError) throw new Error('source_identity_lookup_failed');
  const byCase = new Map((owners ?? []).map((row) => [row.case_id, row.user_id]));
  return data.map((source) => {
    const row = source.org_alignment_cases as unknown as { created_by: string | null };
    const owner = byCase.get(source.case_id) || row?.created_by;
    if (!owner) throw new Error('source_identity_lookup_failed');
    return owner;
  });
}

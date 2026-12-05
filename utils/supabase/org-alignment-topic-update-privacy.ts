import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  checkPublicationText,
  companyPublicationIds,
  insightPublicationIds,
  PublicationPrivacyError,
  requestPublicationIds,
} from '@/utils/supabase/org-alignment-publication-privacy';

/** Compare a proposed public activity against identities related to its source and invitees. */
export async function checkTopicUpdatePublication(
  admin: SupabaseClient,
  companyId: string,
  topicId: string,
  text: string,
) {
  const { data: topic, error } = await admin.from('org_alignment_shared_topics')
    .select('source_alignment_insight_id, source_insight_key')
    .eq('id', topicId).eq('company_id', companyId).maybeSingle();
  if (error || !topic) throw new Error('topic_lookup_failed');

  const ids = new Set(await companyPublicationIds(admin, companyId));
  const { data: members, error: memberError } = await admin.from('company_members')
    .select('user_id').eq('company_id', companyId);
  if (memberError) throw new Error('company_member_lookup_failed');
  for (const member of members ?? []) if (member.user_id) ids.add(member.user_id);
  if (topic.source_alignment_insight_id) {
    for (const id of await insightPublicationIds(admin, topic.source_alignment_insight_id, topic.source_insight_key ?? undefined)) ids.add(id);
  }
  const { data: invitees, error: inviteeError } = await admin.from('org_alignment_topic_meetings')
    .select('org_alignment_topic_meeting_invitees(user_id)')
    .eq('company_id', companyId).eq('topic_id', topicId);
  if (inviteeError) throw new Error('meeting_identity_lookup_failed');
  for (const meeting of invitees ?? []) {
    const attendees = (meeting as { org_alignment_topic_meeting_invitees?: Array<{ user_id?: string }> }).org_alignment_topic_meeting_invitees ?? [];
    for (const attendee of attendees) if (attendee.user_id) ids.add(attendee.user_id);
  }

  const { data: draft, error: draftError } = await admin.from('org_alignment_topic_drafts')
    .select('request_id').eq('company_id', companyId).eq('topic_id', topicId).maybeSingle();
  if (draftError) throw new Error('draft_source_lookup_failed');
  if (draft?.request_id) {
    for (const id of await requestPublicationIds(admin, companyId, draft.request_id)) ids.add(id);
    const { data: request, error: requestError } = await admin.from('org_alignment_requests')
      .select('requester_display_name, requester_department').eq('company_id', companyId).eq('id', draft.request_id).maybeSingle();
    if (requestError || !request) throw new Error('request_identity_lookup_failed');
    const normalized = text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
    const privateTerms = [request?.requester_display_name, request?.requester_department]
      .filter((value): value is string => typeof value === 'string' && !!value.trim());
    if (privateTerms.some((value) => normalized.includes(value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')))) {
      throw new PublicationPrivacyError('個人を特定できる情報が含まれています。削除してから公開してください。');
    }
  }
  await checkPublicationText(admin, text, [...ids]);
}

import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import { requireMembership, type Membership } from '@/lib/server/rbacGuard';

export type OrgAlignmentTopicAccess = {
  membership: Membership;
  topic: { id: string; company_id: string; publication_state: string | null; visibility: string; status: string };
  isAdmin: boolean;
  isOwner: boolean;
};

/** Resolve a topic and its company-scoped permissions from the server-side database. */
export async function getOrgAlignmentTopicAccess(
  admin: SupabaseClient,
  userId: string,
  companyId: string,
  topicId: string,
): Promise<OrgAlignmentTopicAccess | null> {
  const membership = await requireMembership(admin, userId, companyId);
  if (!membership || membership.companyId !== companyId) return null;

  const { data: topic, error } = await admin.from('org_alignment_shared_topics')
    .select('id, company_id, publication_state, visibility, status')
    .eq('id', topicId).eq('company_id', companyId).maybeSingle();
  if (error || !topic) return null;

  const { data: owner, error: ownerError } = await admin.from('org_alignment_topic_owners')
    .select('owner_user_id')
    .eq('topic_id', topicId).eq('company_id', companyId).maybeSingle();
  if (ownerError) throw ownerError;

  return {
    membership,
    topic,
    isAdmin: membership.role === 'admin',
    isOwner: owner?.owner_user_id === userId,
  };
}

export function isPublishedOrgAlignmentTopic(topic: OrgAlignmentTopicAccess['topic']): boolean {
  return topic.publication_state === 'published' || (
    topic.publication_state === null && topic.visibility === 'company' &&
    ['published', 'in_alignment', 'action_planned', 'reflected', 'reflected_to_strategy', 'closed', 'resolved'].includes(topic.status)
  );
}

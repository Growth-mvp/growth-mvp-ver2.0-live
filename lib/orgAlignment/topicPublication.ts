export const emptyTopicContent = {
  title: '', summary: '', companyAxis: '', decision: '',
  actionTitle: '', actionOwner: '', actionDueDate: '',
};

export type TopicContent = typeof emptyTopicContent;

export type TopicDraft = {
  topic_id: string;
  request_id?: string | null;
  content: Partial<TopicContent>;
  revision: number;
  org_alignment_shared_topics: { publication_state: 'draft' | 'published' | 'hidden'; title: string };
  org_alignment_requests?: { submitted_summary: string | null } | null;
};

export function readTopicContent(value: unknown): TopicContent | null {
  if (!value || typeof value !== 'object') return null;
  const content = { ...emptyTopicContent };
  const input = value as Record<string, unknown>;
  for (const field of Object.keys(content) as Array<keyof TopicContent>) {
    const text = input[field];
    if (typeof text !== 'string' || text.trim().length > (field === 'title' ? 120 : 2000)) return null;
    content[field] = text.trim();
  }
  return content;
}

export function readyToPublish(content: TopicContent): boolean {
  const { title, summary, companyAxis, decision, actionTitle, actionOwner, actionDueDate } = content;
  if (!title || !summary || !companyAxis || !decision) return false;
  if (!actionTitle && !actionOwner && !actionDueDate) return true;
  if (!actionTitle || !actionOwner || !/^\d{4}-\d{2}-\d{2}$/.test(actionDueDate)) return false;
  const due = new Date(actionDueDate + 'T00:00:00Z');
  return !Number.isNaN(due.getTime()) && due.toISOString().startsWith(actionDueDate);
}

export const emptyTopicContent = {
  title: '', summary: '', companyAxis: '', decision: '',
  actionTitle: '', actionOwner: '', actionDueDate: '',
};

export type TopicContent = typeof emptyTopicContent;

export type TopicSourceRequest = { id: string; summary: string | null };

export type TopicDraft = {
  topic_id: string;
  request_id?: string | null;
  content: Partial<TopicContent>;
  revision: number;
  org_alignment_shared_topics: { publication_state: 'draft' | 'published' | 'hidden'; title: string };
  org_alignment_requests?: { submitted_summary: string | null } | null;
};

// 以前の画面は、依頼を開いただけでも空の論点を作っていた。
export function topicListTitle(draft: Pick<TopicDraft, 'content' | 'org_alignment_shared_topics'>): string | null {
  const shared = draft.org_alignment_shared_topics;
  const title = draft.content.title?.trim() || shared.title.trim();
  if (title && title !== '全社論点の下書き') return title;
  const description = Object.entries(draft.content)
    .find(([key, value]) => key !== 'title' && value?.trim())?.[1];
  if (description) return description.trim().slice(0, 40);
  if (draft.content.title?.trim() || shared.publication_state !== 'draft') return '名称未設定の論点';
  return null;
}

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

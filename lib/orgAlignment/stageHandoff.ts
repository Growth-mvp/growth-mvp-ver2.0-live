export type HandoffStage = 'stage3' | 'stage4';

export type HandoffDestination = {
  strategyId: string;
  projectId: string;
  projectTitle: string;
  departmentName: string;
};

export type HandoffDisposition = 'settled' | 'routine' | 'deferred' | 'other' | 'not_reflected';

export const dispositionLabels: Record<HandoffDisposition, string> = {
  settled: 'すり合わせによって解決済み',
  routine: '通常業務の中で対応する',
  deferred: '現時点では対応を見送る',
  other: 'その他',
  not_reflected: '実行計画に反映しない',
};

export const stage3Dispositions: HandoffDisposition[] = ['settled', 'routine', 'deferred', 'other'];

export type StageHandoff = {
  id: string;
  shared_topic_id: string;
  target_stage: HandoffStage;
  title: string;
  summary: string;
  owner: string | null;
  due_date: string | null;
  status: 'pending' | 'accepted' | 'closed';
  source_published_at: string;
  adopted_destination: HandoffDestination | null;
  disposition: HandoffDisposition | null;
  disposition_reason: string | null;
  disposition_owner: string | null;
  disposition_due_date: string | null;
  decided_at: string | null;
  org_alignment_shared_topics: { title: string; published_at: string };
};

export type HandoffProject = Omit<HandoffDestination, 'strategyId'> & { canLink: boolean };

export const stageHandoffNames = { stage3: 'STAGE3の部門戦略', stage4: 'STAGE4の実行計画' };

export function topicHandoffHref(topicId: string) {
  return `/org-transformation/shared?topicId=${encodeURIComponent(topicId)}`;
}

export function stageHandoffHref(stage: HandoffStage, candidateId?: string, project?: Omit<HandoffDestination, 'strategyId'>) {
  const params = new URLSearchParams();
  if (candidateId) params.set('topicCandidate', candidateId);
  if (project) {
    params.set('projectId', project.projectId);
    params.set('dept', project.departmentName);
    if (stage === 'stage4') params.set('from', 'stage3');
  }
  return `${stage === 'stage3' ? '/cascade' : '/okr'}?${params}#stage-handoffs`;
}

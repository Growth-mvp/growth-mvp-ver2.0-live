export type ProjectTargetRef = { projectId: string; title: string; ownerUserId?: string | null };

export type ProjectTargetContext<P extends ProjectTargetRef> = {
  text: string;
  projects: readonly P[];
  viewedProjectId?: string | null;
  viewedTitle?: string | null;
  conversationProjectId?: string | null;
  userId?: string | null;
};

const VIEWED_CUE = /この|ここ|今見て|今の|表示中|閲覧中|選択中/;
const OWNED_CUE = /担当|私の|自分の|わたしの|僕の|私が/;
const EARLIER_CUE = /先ほど|さっき|前の|その(施策|計画|プロジェクト|案件|目標|KPI|件|実績|進捗)/;

const squash = (s: string) => s.replace(/[\s　]+/g, '');

/** 操作の対象の案件を、指示の文言と照合できる情報だけで決める。一意に決まらなければ null（聞き返す） */
export function resolveProjectTarget<P extends ProjectTargetRef>(ctx: ProjectTargetContext<P>): P | null {
  const text = squash(ctx.text);
  const named = ctx.projects.filter((p) => p.title && text.includes(squash(p.title)));
  if (named.length === 1) return named[0];
  if (named.length > 1) {
    const viewed = named.find((p) => p.projectId === ctx.viewedProjectId);
    return VIEWED_CUE.test(ctx.text) && viewed ? viewed : null;
  }
  if (VIEWED_CUE.test(ctx.text)) {
    const viewed = ctx.projects.find((p) => p.projectId === ctx.viewedProjectId);
    if (viewed) return viewed;
    const byTitle = ctx.viewedTitle ? ctx.projects.filter((p) => p.title === ctx.viewedTitle) : [];
    return byTitle.length === 1 ? byTitle[0] : null;
  }
  if (OWNED_CUE.test(ctx.text)) {
    if (!ctx.userId) return null;
    const owned = ctx.projects.filter((p) => p.ownerUserId === ctx.userId);
    return owned.length === 1 ? owned[0] : null;
  }
  if (EARLIER_CUE.test(ctx.text)) {
    return ctx.projects.find((p) => p.projectId === ctx.conversationProjectId) ?? null;
  }
  return ctx.projects.length === 1 ? ctx.projects[0] : null;
}

/** 直前のAI回答が扱った計画を、同じ企業・戦略のものに限って取り出す（印が無い回答の前の対象には遡らない） */
export function conversationProjectIdOf(
  messages: ReadonlyArray<{ role: 'user' | 'assistant'; discussedTarget?: { projectId: string; companyId: string; strategyId: string } }>,
  companyId: string | null | undefined,
  strategyId: string | null | undefined,
): string | null {
  const last = [...messages].reverse().find((m) => m.role === 'assistant');
  const target = last?.discussedTarget;
  if (!target || !companyId || !strategyId) return null;
  return target.companyId === companyId && target.strategyId === strategyId ? target.projectId : null;
}

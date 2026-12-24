/** 施策案に担当候補（施策の担当名・KPIの担当）がなければ、所属部門名を仮の担当候補にする（人物名は作らない） */
export function withDepartmentOwnerFallback<T extends object>(project: T, departmentName: string): T {
  if (hasOwnerCandidate(project)) return project;
  return { ...project, ownerName: departmentName };
}

function hasOwnerCandidate(project: object): boolean {
  const { ownerName, kpis } = project as { ownerName?: unknown; kpis?: unknown };
  if (typeof ownerName === 'string' && ownerName.trim() !== '') return true;
  return Array.isArray(kpis) && kpis.some((kpi) => {
    const owner = (kpi as { owner?: unknown } | null)?.owner;
    return typeof owner === 'string' && owner.trim() !== '';
  });
}

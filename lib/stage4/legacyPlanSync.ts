import type { Stage4Baseline, Stage4Current } from '@/types/strategy';

function projectKey(project: Stage4Baseline['projects'][number]): string {
  return project.projectId ? `id:${project.projectId}` : `title:${project.title}`;
}

/** Rebase a legacy STAGE4 plan without replacing its user-authored fields. */
export function rebaseLegacyStage4Current(
  previousBaseline: Stage4Baseline,
  previousCurrent: Stage4Current,
  nextBaseline: Stage4Baseline,
): Stage4Current {
  const oldBaselineById = new Map(
    previousBaseline.projects.filter((p) => p.projectId).map((p) => [p.projectId!, p]),
  );
  const oldBaselineByTitle = new Map(previousBaseline.projects.map((p) => [p.title, p]));
  const oldCurrentById = new Map(
    previousCurrent.projects.filter((p) => p.projectId).map((p) => [p.projectId!, p]),
  );
  const oldCurrentByTitle = new Map(previousCurrent.projects.map((p) => [p.title, p]));
  const matched = new Set<string>();

  const projects = nextBaseline.projects.map((next) => {
    const current = (next.projectId && oldCurrentById.get(next.projectId)) ?? oldCurrentByTitle.get(next.title);
    if (!current) return next;
    matched.add(projectKey(current));
    // Do not carry stale upstream fields across the rebase; user-owned current
    // fields are retained, while identity/title follow the latest STAGE3 project.
    return { ...next, ...current, ...(next.projectId ? { projectId: next.projectId } : {}), title: next.title };
  });

  for (const current of previousCurrent.projects) {
    if (matched.has(projectKey(current))) continue;
    const baseline = (current.projectId && oldBaselineById.get(current.projectId)) ?? oldBaselineByTitle.get(current.title);
    // Keep changed data for removed/renamed legacy projects so an upstream edit
    // cannot silently erase hand-entered work. Unchanged removed rows are dropped.
    if (current.sourceProjectRemoved || (baseline && JSON.stringify(current) !== JSON.stringify(baseline))) {
      projects.push({ ...current, sourceProjectRemoved: true });
    }
  }

  return { projects };
}

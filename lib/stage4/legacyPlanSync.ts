import type {
  Stage4Baseline,
  Stage4Current,
  Stage4CurrentProject,
  Stage4ProjectSnapshot,
} from '@/types/strategy';

const editableFields = ['title', 'skillRequirements', 'humanInvestments', 'valueDriverLinks'] as const;

function hasId<T extends Stage4ProjectSnapshot>(project: T | undefined): project is T & { projectId: string } {
  return typeof project?.projectId === 'string' && project.projectId.length > 0;
}

function valueEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => valueEqual(value, right[index]));
  }
  const leftObject = left as Record<string, unknown>;
  const rightObject = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObject).sort();
  const rightKeys = Object.keys(rightObject).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && valueEqual(leftObject[key], rightObject[key]));
}

function sameOwnValue(left: object, right: object, key: string): boolean {
  const leftHas = Object.prototype.hasOwnProperty.call(left, key);
  const rightHas = Object.prototype.hasOwnProperty.call(right, key);
  return leftHas === rightHas && (!leftHas || valueEqual((left as any)[key], (right as any)[key]));
}

function findUniqueById<T extends Stage4ProjectSnapshot>(projects: T[], id: string): T | undefined {
  const matches = projects.filter((project) => project.projectId === id);
  return matches.length === 1 ? matches[0] : undefined;
}

function findLegacyTitleMatch(
  previousBaseline: Stage4ProjectSnapshot[],
  previousCurrent: Stage4CurrentProject[],
  nextBaseline: Stage4ProjectSnapshot[],
  next: Stage4ProjectSnapshot,
): { baseline: Stage4ProjectSnapshot; current: Stage4CurrentProject } | undefined {
  const oldBases = previousBaseline.filter((project) => !hasId(project) && project.title === next.title);
  const newMatches = nextBaseline.filter((project) => project.title === next.title);
  if (oldBases.length !== 1 || newMatches.length !== 1) return undefined;
  const oldBase = oldBases[0];
  const oldCurrents = previousCurrent.filter((project) => !hasId(project) && project.title === next.title);
  if (oldCurrents.length !== 1) return undefined;
  return { baseline: oldBase, current: oldCurrents[0] };
}

function mergeKpis(
  oldBaseline: Record<string, number> | undefined,
  current: Record<string, number> | undefined,
  nextBaseline: Record<string, number> | undefined,
): Record<string, number> | undefined {
  const oldKpis = oldBaseline ?? {};
  const currentKpis = current ?? {};
  const nextKpis = nextBaseline ?? {};
  const result: Record<string, number> = {};
  const keys = new Set([...Object.keys(oldKpis), ...Object.keys(currentKpis), ...Object.keys(nextKpis)]);
  for (const key of keys) {
    const oldHas = Object.prototype.hasOwnProperty.call(oldKpis, key);
    const currentHas = Object.prototype.hasOwnProperty.call(currentKpis, key);
    const nextHas = Object.prototype.hasOwnProperty.call(nextKpis, key);
    const userChanged = oldHas !== currentHas || (oldHas && currentHas && !valueEqual(oldKpis[key], currentKpis[key]));
    if (userChanged) {
      if (currentHas) result[key] = currentKpis[key]; // includes user-added KPI; omitted key is a user deletion
    } else if (nextHas) {
      result[key] = nextKpis[key];
    }
  }
  return Object.keys(result).length > 0 || nextBaseline !== undefined || current !== undefined ? result : undefined;
}

function mergeProject(
  oldBaseline: Stage4ProjectSnapshot | undefined,
  current: Stage4CurrentProject,
  nextBaseline: Stage4ProjectSnapshot,
): Stage4CurrentProject {
  // Older retained rows created before removedBaseline existed have no safe
  // three-way base. Preserve their current values for the same stable ID.
  const old = oldBaseline ?? current.removedBaseline;
  const merged: Record<string, unknown> = { ...nextBaseline };
  for (const field of editableFields) {
    const userChanged = !old || !sameOwnValue(old, current, field);
    if (userChanged && Object.prototype.hasOwnProperty.call(current, field)) merged[field] = (current as any)[field];
    else if (userChanged && !Object.prototype.hasOwnProperty.call(current, field)) delete merged[field];
  }
  merged.kpiTargets = mergeKpis(old?.kpiTargets, current.kpiTargets, nextBaseline.kpiTargets);
  if (nextBaseline.projectId) merged.projectId = nextBaseline.projectId;
  else delete merged.projectId;
  delete merged.sourceProjectRemoved;
  delete merged.removedBaseline;
  return merged as Stage4CurrentProject;
}

function isEdited(oldBaseline: Stage4ProjectSnapshot, current: Stage4CurrentProject): boolean {
  if (current.sourceProjectRemoved) return true;
  if (!sameOwnValue(oldBaseline, current, 'title')) return true;
  if (!valueEqual(oldBaseline.kpiTargets, current.kpiTargets)) return true;
  return editableFields.slice(1).some((field) => !sameOwnValue(oldBaseline, current, field));
}

/**
 * Three-way merge for the old STAGE4 editor: untouched fields take the latest
 * STAGE3 value, edited fields remain as entered, and KPI keys merge separately.
 */
export function rebaseLegacyStage4Current(
  previousBaseline: Stage4Baseline,
  previousCurrent: Stage4Current,
  nextBaseline: Stage4Baseline,
): Stage4Current {
  const matchedCurrent = new Set<Stage4CurrentProject>();
  const projects: Stage4CurrentProject[] = [];

  for (const next of nextBaseline.projects) {
    let oldBaseline: Stage4ProjectSnapshot | undefined;
    let current: Stage4CurrentProject | undefined;

    if (hasId(next)) {
      oldBaseline = findUniqueById(previousBaseline.projects, next.projectId);
      current = findUniqueById(previousCurrent.projects, next.projectId);
      if (current && !oldBaseline) oldBaseline = current.removedBaseline;
    }

    // Title matching is allowed only for unambiguous ID-less legacy snapshots.
    // A pair of known, different IDs with the same title is never considered a match.
    if (!current && !oldBaseline) {
      const legacy = findLegacyTitleMatch(previousBaseline.projects, previousCurrent.projects, nextBaseline.projects, next);
      if (legacy) ({ baseline: oldBaseline, current } = legacy);
    }

    if (current) {
      matchedCurrent.add(current);
      projects.push(mergeProject(oldBaseline, current, next));
    } else {
      projects.push({ ...next });
    }
  }

  for (const current of previousCurrent.projects) {
    if (matchedCurrent.has(current)) continue;
    const legacyTitleMatches = previousBaseline.projects.filter((project) => !hasId(project) && project.title === current.title);
    const oldBaseline = hasId(current)
      ? findUniqueById(previousBaseline.projects, current.projectId) ?? current.removedBaseline
      : legacyTitleMatches.length === 1
        ? legacyTitleMatches[0]
        : current.removedBaseline;

    const ambiguousLegacyRow = !hasId(current) && legacyTitleMatches.length !== 1;
    if (current.sourceProjectRemoved || ambiguousLegacyRow || (oldBaseline && isEdited(oldBaseline, current))) {
      projects.push({
        ...current,
        sourceProjectRemoved: true,
        ...(oldBaseline ? { removedBaseline: { ...oldBaseline } } : {}),
      });
    }
  }

  return { projects };
}

/** Archived rows are for recovery in the editor only; downstream contexts must ignore them. */
export function activeStage4Projects(current: Stage4Current): Stage4CurrentProject[] {
  return current.projects.filter((project) => !project.sourceProjectRemoved);
}

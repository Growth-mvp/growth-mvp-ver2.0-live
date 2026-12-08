import { isProjectActive } from '@/lib/cascade/projectLifecycle';
import { stableIdOf } from '@/lib/stage4/plan/projectResolver';

export type DiscussedCandidate = { label: string; projectId: string; title: string; departmentName: string };

export type DiscussedTarget = { projectId: string; title: string; departmentName: string };

const MAX_CANDIDATES = 30;
const MARKER = /\[対象:\s*(p\d{1,3})\s*\]/g;

/** 戦略の計画の候補。番号は回答のための仮の印で、保存や照合には使わない（計画IDで照合する） */
export function discussedCandidatesOf(
  projects: ReadonlyArray<{ departmentName: string; projectId: string; title: string }>,
): DiscussedCandidate[] {
  return projects.slice(0, MAX_CANDIDATES).map((p, i) => ({ label: `p${i + 1}`, ...p }));
}

/** 戦略の部門から、有効な計画の候補を作る（計画IDは、クライアントの照合と同じ規則で作る） */
export function discussedCandidatesFromDepartments(departments: unknown): DiscussedCandidate[] {
  const rows: Array<{ departmentName: string; projectId: string; title: string }> = [];
  for (const d of Array.isArray(departments) ? departments : []) {
    const dept = d as { name?: unknown; projects?: unknown };
    for (const p of Array.isArray(dept.projects) ? dept.projects : []) {
      const rec = p as Record<string, unknown>;
      const projectId = stableIdOf(rec);
      const title = String(rec.title ?? '').trim();
      if (projectId && title && isProjectActive(rec)) rows.push({ departmentName: String(dept.name ?? ''), projectId, title });
    }
  }
  return discussedCandidatesOf(rows);
}

export function discussedCandidatesBlock(candidates: readonly DiscussedCandidate[]): string {
  if (candidates.length === 0) return '';
  return [
    '【相談で扱う計画の候補】',
    ...candidates.map((c) => `${c.label}：${c.title}（${c.departmentName}）`),
    '回答が、この中のひとつの計画について話している場合だけ、回答の末尾に [対象: 番号] と1つ書く（例：[対象: p2]）。複数の計画を並べて扱うとき、どの計画か特定できないとき、計画の話でないときは書かない。この印は利用者には表示されない。',
  ].join('\n');
}

/** 回答の本文から印を外し、印が指す計画を1つだけ返す（印が複数の計画を指すとき、または候補に無いときは null） */
export function extractDiscussedTarget(
  content: string,
  candidates: readonly DiscussedCandidate[],
): { content: string; target: DiscussedTarget | null } {
  const labels = new Set([...content.matchAll(MARKER)].map((m) => m[1]));
  const stripped = content.replace(MARKER, '').replace(/\s+$/, '');
  if (labels.size !== 1) return { content: stripped, target: null };
  const hit = candidates.find((c) => c.label === [...labels][0]);
  if (!hit) return { content: stripped, target: null };
  return { content: stripped, target: { projectId: hit.projectId, title: hit.title, departmentName: hit.departmentName } };
}

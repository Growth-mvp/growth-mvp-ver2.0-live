import type { Department, Project } from '@/types/strategy';

/** 積極支援がどの範囲のデータを使えるか。役割と所属から決め、個人プロフィールでは決めない。 */
export type CompanionScope =
  | { kind: 'COMPANY' }
  | { kind: 'DEPARTMENT'; departmentId: string }
  | { kind: 'OWN_PROJECTS'; userId: string };

export function companionScopeOf(args: {
  role: unknown;
  userId: string;
  departmentId: string | null | undefined;
}): CompanionScope | null {
  if (!args.userId) return null;
  if (args.role === 'admin') return { kind: 'COMPANY' };
  if (args.role === 'manager' && args.departmentId) {
    return { kind: 'DEPARTMENT', departmentId: String(args.departmentId) };
  }
  if (args.role === 'manager' || args.role === 'member') {
    return { kind: 'OWN_PROJECTS', userId: args.userId };
  }
  return null;
}

export function isCompanyWideScope(scope: CompanionScope): boolean {
  return scope.kind === 'COMPANY';
}

/** 範囲外の部門・プロジェクトを除いた部門一覧を返す。元の配列は変更しない。 */
export function filterDepartmentsForScope(departments: Department[], scope: CompanionScope): Department[] {
  if (scope.kind === 'COMPANY') return departments;
  if (scope.kind === 'DEPARTMENT') {
    return departments.filter((d, i) => departmentKeyOf(d, i) === scope.departmentId);
  }
  const result: Department[] = [];
  for (const d of departments) {
    const projects = (Array.isArray(d.projects) ? d.projects : []).filter(
      (p: Project) => p?.ownerUserId === scope.userId,
    );
    if (projects.length > 0) result.push({ ...d, projects });
  }
  return result;
}

function departmentKeyOf(d: Department, index: number): string {
  return d.id != null ? String(d.id) : `dept_${index}`;
}

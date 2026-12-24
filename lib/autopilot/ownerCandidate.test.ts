import { withDepartmentOwnerFallback } from './ownerCandidate';

describe('AutoPilotの担当候補の補完', () => {
  it('施策の担当名があれば、そのまま使う', () => {
    const project = { title: '施策', ownerName: '営業企画' };
    expect(withDepartmentOwnerFallback(project, '営業部')).toBe(project);
  });

  it('KPIに担当があれば、部門名は入れない', () => {
    const project = { title: '施策', kpis: [{ label: '粗利', owner: '経理' }] };
    expect(withDepartmentOwnerFallback(project, '営業部')).toBe(project);
  });

  it('担当候補がなければ、所属部門名を仮の担当候補にする', () => {
    const project = { title: '施策', kpis: [{ label: '粗利', owner: '' }] };
    expect(withDepartmentOwnerFallback(project, '営業部')).toEqual({ ...project, ownerName: '営業部' });
  });

  it('元の施策データは変えない', () => {
    const project = { title: '施策' };
    withDepartmentOwnerFallback(project, '営業部');
    expect(project).toEqual({ title: '施策' });
  });
});

import { deleteAllPersonalProfiles, loadPersonalContextBlock, getPersonalProfile } from './server';
import type { Department } from '@/types/strategy';

function fakeAdmin(result: { data: unknown; error: { message: string } | null }) {
  const eqCalls: [string, unknown][] = [];
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = (column: string, value: unknown) => {
    eqCalls.push([column, value]);
    return chain;
  };
  chain.maybeSingle = async () => result;
  const admin = { from: () => chain } as unknown as Parameters<typeof getPersonalProfile>[0];
  return { admin, eqCalls };
}

const departments = [
  {
    id: 7,
    name: '営業部',
    projects: [{ title: '新規開拓', ownerUserId: 'user-a' }],
  },
] as unknown as Department[];

describe('getPersonalProfile', () => {
  it('scopes the read to the given user and company', async () => {
    const { admin, eqCalls } = fakeAdmin({ data: null, error: null });
    await getPersonalProfile(admin, 'user-a', 'company-1');
    expect(eqCalls).toEqual([
      ['user_id', 'user-a'],
      ['company_id', 'company-1'],
    ]);
  });

  it('returns null when no profile is saved for the company', async () => {
    const { admin } = fakeAdmin({ data: null, error: null });
    await expect(getPersonalProfile(admin, 'user-a', 'company-1')).resolves.toBeNull();
  });

  it('maps stored columns to the profile shape', async () => {
    const { admin } = fakeAdmin({
      data: {
        position_category: 'project_owner',
        job_title: 'PMO',
        grade_label: null,
        responsibilities: null,
        consulting_style: 'concrete',
      },
      error: null,
    });
    await expect(getPersonalProfile(admin, 'user-a', 'company-1')).resolves.toEqual({
      positionCategory: 'project_owner',
      jobTitle: 'PMO',
      gradeLabel: null,
      responsibilities: null,
      consultingStyle: 'concrete',
    });
  });
});

describe('loadPersonalContextBlock', () => {
  it('returns an empty string when the profile is not set, so normal consulting continues', async () => {
    const { admin } = fakeAdmin({ data: null, error: null });
    await expect(
      loadPersonalContextBlock(admin, { userId: 'user-a', companyId: 'company-1', departmentId: '7', departments, role: 'member', question: '' })
    ).resolves.toBe('');
  });

  it('adds department name and owned projects found by ownerUserId', async () => {
    const { admin } = fakeAdmin({
      data: {
        position_category: 'field_staff',
        job_title: null,
        grade_label: null,
        responsibilities: null,
        consulting_style: 'auto',
      },
      error: null,
    });
    const block = await loadPersonalContextBlock(admin, {
      userId: 'user-a',
      companyId: 'company-1',
      departmentId: '7',
      departments,
      role: 'member',
      question: '',
    });
    expect(block).toContain('所属部門: 営業部');
    expect(block).toContain('新規開拓（営業部）');
  });

  it('gives a manager the projects of their department, and a member only the projects they own', async () => {
    const deptWithOthers = [
      {
        id: 7,
        name: '営業部',
        projects: [
          { title: '新規開拓', ownerUserId: 'user-a' },
          { title: '既存深耕', ownerUserId: 'user-b' },
        ],
      },
    ] as unknown as Department[];
    const row = {
      position_category: 'dept_manager',
      job_title: null,
      grade_label: null,
      responsibilities: null,
      consulting_style: 'auto',
    };
    const manager = await loadPersonalContextBlock(fakeAdmin({ data: row, error: null }).admin, {
      userId: 'user-a',
      companyId: 'company-1',
      departmentId: '7',
      departments: deptWithOthers,
      role: 'manager',
      question: '',
    });
    expect(manager).toContain('新規開拓（営業部）［担当］');
    expect(manager).toContain('既存深耕（営業部）［所属部門の施策・担当は別］');

    const member = await loadPersonalContextBlock(fakeAdmin({ data: row, error: null }).admin, {
      userId: 'user-a',
      companyId: 'company-1',
      departmentId: '7',
      departments: deptWithOthers,
      role: 'member',
      question: '',
    });
    expect(member).toContain('新規開拓（営業部）［担当］');
    expect(member).not.toContain('既存深耕');
  });

  it('propagates read errors so the caller can fall back without personal context', async () => {
    const { admin } = fakeAdmin({ data: null, error: { message: 'relation does not exist' } });
    await expect(
      loadPersonalContextBlock(admin, { userId: 'user-a', companyId: 'company-1', departmentId: null, departments, role: 'member', question: '' })
    ).rejects.toThrow('personal_profile_read_failed');
  });
});

describe('deleteAllPersonalProfiles', () => {
  it('deletes only the user’s own rows across companies and returns how many were removed', async () => {
    const eqCalls: [string, unknown][] = [];
    const chain: Record<string, unknown> = {};
    chain.delete = () => chain;
    chain.eq = (column: string, value: unknown) => {
      eqCalls.push([column, value]);
      return chain;
    };
    chain.select = async () => ({ data: [{ company_id: 'company-1' }, { company_id: 'company-2' }], error: null });
    const admin = { from: () => chain } as unknown as Parameters<typeof getPersonalProfile>[0];

    await expect(deleteAllPersonalProfiles(admin, 'user-a')).resolves.toBe(2);
    expect(eqCalls).toEqual([['user_id', 'user-a']]);
  });
});

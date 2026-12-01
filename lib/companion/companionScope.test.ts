import { companionScopeOf, filterDepartmentsForScope } from './companionScope';
import { decodeRiskStored, encodeRiskStored } from './companionRiskClient';
import { riskInputsOf } from './companionRiskSource';
import type { Department } from '@/types/strategy';

const departments = [
  {
    id: 'dept-sales',
    name: '営業部',
    projects: [
      {
        title: '新規開拓',
        ownerUserId: 'user-a',
        okrsV2: [
          {
            label: '新規受注件数',
            due: '2000-01-01',
            unit: '件',
            target: 10,
            actual: { value: 3, asOf: '2026-10-01', recordedAt: '2026-10-01' },
          },
        ],
      },
      {
        title: '既存深耕',
        ownerUserId: 'user-b',
        okrsV2: [
          {
            label: '既存顧客の継続率',
            due: '2000-01-01',
            unit: '%',
            target: 90,
            actual: { value: 0.5, asOf: '2026-10-01', recordedAt: '2026-10-01' },
          },
        ],
      },
      { title: '担当者未定', ownerUserId: null },
    ],
  },
  {
    id: 'dept-it',
    name: '開発部',
    projects: [{ title: '基盤刷新', ownerName: 'user-a' }],
  },
] as unknown as Department[];

describe('companionScopeOf', () => {
  it('gives admins the company scope', () => {
    expect(companionScopeOf({ role: 'admin', userId: 'user-a', departmentId: null })).toEqual({ kind: 'COMPANY' });
  });

  it('limits a manager with a department to that department', () => {
    expect(companionScopeOf({ role: 'manager', userId: 'user-a', departmentId: 'dept-sales' })).toEqual({
      kind: 'DEPARTMENT',
      departmentId: 'dept-sales',
    });
  });

  it('limits a member, or a manager without a department, to owned projects', () => {
    expect(companionScopeOf({ role: 'member', userId: 'user-a', departmentId: 'dept-sales' })).toEqual({
      kind: 'OWN_PROJECTS',
      userId: 'user-a',
    });
    expect(companionScopeOf({ role: 'manager', userId: 'user-a', departmentId: null })).toEqual({
      kind: 'OWN_PROJECTS',
      userId: 'user-a',
    });
  });

  it('gives no scope for unknown roles or a missing user', () => {
    expect(companionScopeOf({ role: 'viewer', userId: 'user-a', departmentId: null })).toBeNull();
    expect(companionScopeOf({ role: 'member', userId: '', departmentId: null })).toBeNull();
  });
});

describe('filterDepartmentsForScope', () => {
  it('keeps the whole list for the company scope', () => {
    expect(filterDepartmentsForScope(departments, { kind: 'COMPANY' })).toBe(departments);
  });

  it('keeps only projects owned by the user, matched by ownerUserId and never by name', () => {
    const scoped = filterDepartmentsForScope(departments, { kind: 'OWN_PROJECTS', userId: 'user-a' });
    expect(scoped.map((d) => d.name)).toEqual(['営業部']);
    expect(scoped[0].projects.map((p) => p.title)).toEqual(['新規開拓']);
  });

  it('keeps only the matching department for the department scope', () => {
    const scoped = filterDepartmentsForScope(departments, { kind: 'DEPARTMENT', departmentId: 'dept-it' });
    expect(scoped.map((d) => d.name)).toEqual(['開発部']);
  });

  it('does not mutate the original departments', () => {
    filterDepartmentsForScope(departments, { kind: 'OWN_PROJECTS', userId: 'user-a' });
    expect(departments[0].projects).toHaveLength(3);
  });
});

describe('scoped risk facts', () => {
  const now = new Date('2026-12-01T00:00:00Z');

  it('reports only owned-project facts and no company-wide finance facts when finance is withheld', () => {
    const scoped = filterDepartmentsForScope(departments, { kind: 'OWN_PROJECTS', userId: 'user-a' });
    const inputs = riskInputsOf({
      departments: scoped,
      companyId: 'company-1',
      currentYear: 2026,
      now,
      fiscalYearEnd: undefined,
      csvFinanceData: undefined,
      financePL: undefined,
      financeBS: undefined,
      companyTargets: undefined,
    } as any);
    const text = inputs.facts.map((f) => f.text).join('\n');
    expect(inputs.facts.some((f) => f.category === 'CASH' || f.category === 'TARGET')).toBe(false);
    expect(text).toContain('新規開拓');
    expect(text).not.toContain('既存深耕');
  });
});

describe('scope-limited risk result', () => {
  it('keeps the scope-limited AI state when a stored risk result is restored', () => {
    const stored = encodeRiskStored({
      status: 'ISSUES',
      serious: false,
      body: '担当の範囲の点検',
      aiState: 'SCOPE_LIMITED',
    });
    expect(decodeRiskStored(stored)?.aiState).toBe('SCOPE_LIMITED');
  });
});

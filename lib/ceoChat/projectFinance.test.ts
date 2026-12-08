import type { Department, FinanceEffect } from '@/types/strategy';
import { buildProjectFinanceBlock, isProjectFinanceQuestion } from './projectFinance';

const confirmed = { confirmed: true, sourceNote: '見積書（架空）', source: 'USER_INPUT' as const };

const effect = (directAmountYen: number): FinanceEffect =>
  ({
    ...confirmed,
    kind: 'COST_REDUCTION',
    method: 'DIRECT_AMOUNT',
    directAmountYen,
    amountBasis: 'ANNUAL',
    startYm: '2027-04',
    endYm: '2028-03',
  }) as FinanceEffect;

const departments = [
  {
    id: 'd1',
    name: '宅配事業',
    projects: [
      { id: 'pA', title: 'Alpha施策', ownerUserId: 'u1', financeEffect: effect(5_000_000) },
      { id: 'pB', title: 'Beta施策', ownerUserId: 'u2', financeEffect: effect(3_000_000) },
    ],
  },
] as unknown as Department[];

const NOW = new Date('2026-12-08T00:00:00Z');
const block = (question: string, focusedProjectId?: string, ownerUserId?: string) =>
  buildProjectFinanceBlock({ departments, fiscalYearEnd: '3', question, focusedProjectId, ownerUserId, now: NOW });

describe('財務相談への入り方', () => {
  it('「利益」だけの計画の質問も、財務経路に入る', () => {
    expect(isProjectFinanceQuestion('プロジェクトの利益はどの程度か？')).toBe(true);
    expect(isProjectFinanceQuestion('この計画の利益はどの程度か？')).toBe(true);
  });

  it('計画や施策を指さない一般の利益の質問は、財務経路に入らない', () => {
    expect(isProjectFinanceQuestion('利益を増やすには？')).toBe(false);
    expect(isProjectFinanceQuestion('会社の利益を増やすには？')).toBe(false);
  });

  it('利益の種類が特定できない質問は、どの利益かを確認させる（営業利益と明示した質問は確認しない）', () => {
    expect(block('プロジェクトの利益はどの程度か？')).toContain('どの利益かを確認してから答える');
    expect(block('プロジェクトの営業利益はどの程度か？')).not.toContain('どの利益かを確認してから答える');
  });
});

describe('財務相談の対象計画の選び方', () => {
  it('「先ほどの計画」は、会話で扱った計画を選ぶ（閲覧中の計画ではない）', () => {
    const text = buildProjectFinanceBlock({ departments, fiscalYearEnd: '3', question: '先ほどの計画の営業利益はどの程度か？', focusedProjectId: 'pB', conversationProjectId: 'pA', now: NOW });
    expect(text).toContain('Alpha施策');
    expect(text).not.toContain('Beta施策');
  });

  it('名前が挙がった計画を優先し、閲覧中の計画に引っ張られない', () => {
    const text = block('Beta施策の利益はどの程度か？', 'pA', 'u1');
    expect(text).toContain('Beta施策');
    expect(text).not.toContain('Alpha施策');
  });

  it('「この計画」と閲覧対象を指す質問では、閲覧中の計画だけを使う', () => {
    const text = block('この計画の利益はどの程度か？', 'pB', 'u1');
    expect(text).toContain('Beta施策');
    expect(text).not.toContain('Alpha施策');
  });

  it('本人の担当を聞く質問では、閲覧中の別計画ではなく本人が担当の計画を使う', () => {
    const text = block('私の担当プロジェクトの利益はどの程度か？', 'pB', 'u1');
    expect(text).toContain('Alpha施策');
    expect(text).not.toContain('Beta施策');
  });

  it('対象が曖昧な質問は、閲覧中の計画に絞り込まず、全計画を渡す', () => {
    const text = block('プロジェクトの利益はどの程度か？', 'pB', 'u1');
    expect(text).toContain('Alpha施策');
    expect(text).toContain('Beta施策');
  });

  it('閲覧情報がなければ、担当の質問でも本人の担当が特定できる計画だけに絞る', () => {
    const text = block('担当プロジェクトの利益はどの程度か？', undefined, 'u2');
    expect(text).toContain('Beta施策');
    expect(text).not.toContain('Alpha施策');
  });
});

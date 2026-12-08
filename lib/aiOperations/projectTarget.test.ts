import { conversationProjectIdOf, resolveProjectTarget, type ProjectTargetRef } from './projectTarget';

const A: ProjectTargetRef = { projectId: 'a', title: '新規商談の創出', ownerUserId: 'me' };
const B: ProjectTargetRef = { projectId: 'b', title: '歩留まり改善', ownerUserId: 'other' };
const C: ProjectTargetRef = { projectId: 'c', title: '採用計画', ownerUserId: null };
const ALL = [A, B, C];

const r = (text: string, extra: Partial<Parameters<typeof resolveProjectTarget>[0]> = {}) =>
  resolveProjectTarget({ text, projects: ALL, viewedProjectId: null, userId: 'me', ...extra });

describe('対象の案件の解決（共通の原則）', () => {
  it('名前が一意に一致すれば、それを選ぶ（閲覧中より優先）', () => {
    expect(r('歩留まり改善の目標を変えて', { viewedProjectId: 'a' })).toBe(B);
  });

  it('名前が複数一致し、指示語で絞れなければ決めない', () => {
    expect(r('新規商談の創出と採用計画の目標を変えて', { viewedProjectId: 'a' })).toBeNull();
  });

  it('指示語（この・ここ・今見ている）があるときだけ、閲覧中の案件を選ぶ', () => {
    expect(r('この目標を変えて', { viewedProjectId: 'b' })).toBe(B);
    expect(r('ここの目標を変えて', { viewedProjectId: 'b' })).toBe(B);
    expect(r('目標を変えて', { viewedProjectId: 'b' })).toBeNull();
  });

  it('閲覧中の案件が一覧に無いときは、指示語があっても別の案件を選ばない', () => {
    expect(r('この目標を変えて', { viewedProjectId: 'zzz' })).toBeNull();
  });

  it('「私の担当」は、本人が担当の案件が1つだけのときに選ぶ（閲覧中の案件ではない）', () => {
    expect(r('私の担当の目標を変えて', { viewedProjectId: 'b' })).toBe(A);
    expect(r('私の担当の目標を変えて', { viewedProjectId: 'b', userId: 'nobody' })).toBeNull();
  });

  it('「私の担当」が複数あるときは決めない', () => {
    const many = [A, { ...C, ownerUserId: 'me' }];
    expect(resolveProjectTarget({ text: '私の担当の目標を変えて', projects: many, viewedProjectId: 'a', userId: 'me' })).toBeNull();
  });

  it('「先ほど」は、直近の相談の案件を選ぶ（閲覧中の案件ではない）', () => {
    expect(r('先ほどの目標を変えて', { viewedProjectId: 'b', conversationProjectId: 'a' })).toBe(A);
    expect(r('先ほどの目標を変えて', { viewedProjectId: 'b', conversationProjectId: null })).toBeNull();
  });

  it('指示語も名前も無いときは、案件が1つだけならその案件、複数なら決めない（閲覧中の案件は使わない）', () => {
    expect(r('目標を変えて', { viewedProjectId: 'b' })).toBeNull();
    expect(resolveProjectTarget({ text: '目標を変えて', projects: [A], viewedProjectId: null, userId: 'me' })).toBe(A);
  });
});

describe('相談の送信キーから、会話の案件を取り出す', () => {
  it('同じ企業・戦略の直近の相談の案件IDを返す', () => {
    const msgs = [
      { execKey: 'c1|s1|d1|a' },
      { execKey: 'c1|s1|d2|b' },
      {},
    ];
    expect(conversationProjectIdOf(msgs, 'c1', 's1')).toBe('b');
  });

  it('別の企業・戦略の送信キーは使わない', () => {
    expect(conversationProjectIdOf([{ execKey: 'c9|s1|d1|a' }], 'c1', 's1')).toBeNull();
    expect(conversationProjectIdOf([{ execKey: 'c1|s9|d1|a' }], 'c1', 's1')).toBeNull();
  });

  it('送信キーが無ければ null', () => {
    expect(conversationProjectIdOf([{}], 'c1', 's1')).toBeNull();
    expect(conversationProjectIdOf([{ execKey: 'c1|s1|d1|a' }], null, 's1')).toBeNull();
  });
});

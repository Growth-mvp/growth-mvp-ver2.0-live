import { applyIssueEdits, hasIssueEditDiff, isIssueAnalysisScopeCurrent, mergeReanalyzedIssues } from './issueAnalysis';

const issue = (id: string, title: string, content = 'AI案') => ({ id, title, content, priority: 1 });

describe('経営課題の再分析と編集', () => {
  it('未編集の課題は最新AI案に置き換える', () => {
    const next = issue('stable-1', '新しい課題名', '最新内容');
    expect(mergeReanalyzedIssues([issue('stable-1', '旧課題名')], [next], {})).toEqual([next]);
  });

  it('変更されたフィールドを安定IDで保護し、その他は最新結果に更新する', () => {
    const result = mergeReanalyzedIssues(
      [issue('stable-1', '以前の名称'), issue('stable-2', '未編集課題')],
      [issue('stable-1', 'AI更新名', 'AI更新内容'), issue('stable-2', '新しい未編集課題', '最新')],
      { 'stable-1': { title: '経営者が変更した名称' } }
    );
    expect(applyIssueEdits(result[0], { title: '経営者が変更した名称' })).toEqual(issue('stable-1', '経営者が変更した名称', 'AI更新内容'));
    expect(result[1]).toEqual(issue('stable-2', '新しい未編集課題', '最新'));
  });

  it('AIが別課題を返しても編集済み課題を保持し、無関係な差分を保護扱いしない', () => {
    const edited = issue('stable-1', '古い課題');
    const sameValueEdit = { 'stable-1': { title: '古い課題' } };
    expect(hasIssueEditDiff(edited, sameValueEdit['stable-1'])).toBe(false);
    expect(mergeReanalyzedIssues([edited], [issue('new-1', '別の課題')], { 'stable-1': { title: '手入力の課題' } })).toEqual([edited, issue('new-1', '別の課題')]);
  });

  it('課題の表示名変更はIDを変更しない', () => {
    const row = issue('stable-1', '入力中');
    const edited = applyIssueEdits(row, { title: '入力中にさらに変更' });
    expect(edited.id).toBe('stable-1');
    expect(hasIssueEditDiff(row, { title: '入力中にさらに変更' })).toBe(true);
  });

  it.each([
    [{ companyId: 'company-a', strategyId: 's1', userId: 'u1', runId: 1 }, { companyId: 'company-b', strategyId: 's1', userId: 'u1', runId: 1 }],
    [{ companyId: 'company-a', strategyId: 's1', userId: 'u1', runId: 1 }, { companyId: 'company-a', strategyId: 's2', userId: 'u1', runId: 1 }],
    [{ companyId: 'company-a', strategyId: 's1', userId: 'u1', runId: 1 }, { companyId: 'company-a', strategyId: 's1', userId: 'u2', runId: 1 }],
    [{ companyId: 'company-a', strategyId: 's1', userId: 'u1', runId: 1 }, { companyId: 'company-a', strategyId: 's1', userId: 'u1', runId: 2 }],
  ])('対象または実行世代が変わった応答を破棄する (%o, %o)', (expected, current) => {
    expect(isIssueAnalysisScopeCurrent(expected, current)).toBe(false);
  });
});

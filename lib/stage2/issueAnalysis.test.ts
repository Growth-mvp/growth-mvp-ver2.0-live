import { applyIssueEdits, effectiveIssueRows, externalAnalysisFingerprintOf, hasIssueEditDiff, isExternalAnalysisCurrent, isIssueAnalysisScopeCurrent } from './issueAnalysis';

const issue = (id: string, title: string, content = 'AI案') => ({ id, title, content, priority: 1 });

describe('経営課題の再分析と編集', () => {
  it('未編集の課題は最新AI案に置き換える', () => {
    const next = issue('stable-1', '新しい課題名', '最新内容');
    expect(effectiveIssueRows([next], {})).toEqual([next]);
  });

  it('同じ課題の変更フィールドを安定IDで保護し、その他は最新結果に更新する', () => {
    const result = effectiveIssueRows(
      [issue('stable-1', '以前の名称', 'AI更新内容'), issue('stable-2', '新しい未編集課題', '最新')],
      { 'stable-1': { title: '経営者が変更した名称' } },
      { 'stable-1': issue('stable-1', '以前の名称') }
    );
    expect(applyIssueEdits(result[0], { title: '経営者が変更した名称' })).toEqual(issue('stable-1', '経営者が変更した名称', 'AI更新内容'));
    expect(result[1]).toEqual(issue('stable-2', '新しい未編集課題', '最新'));
  });

  it('IDが再利用されても元のタイトルと異なる課題には編集内容を混ぜない', () => {
    const fresh = issue('stable-1', '別の課題', '新AI内容');
    const old = issue('stable-1', '以前の課題', '以前のAI内容');
    const result = effectiveIssueRows([fresh], { 'stable-1': { title: '経営者の編集', content: '編集内容' } }, { 'stable-1': old });
    expect(result).toEqual([fresh, { ...old, title: '経営者の編集', content: '編集内容' }]);
  });

  it('AIが別課題を返しても最新原本を全件保持し、編集済みの旧課題を別行で保護する', () => {
    const edited = issue('stable-1', '古い課題');
    const sameValueEdit = { 'stable-1': { title: '古い課題' } };
    expect(hasIssueEditDiff(edited, sameValueEdit['stable-1'])).toBe(false);
    const fresh = Array.from({ length: 5 }, (_, i) => issue(`new-${i + 1}`, `最新AI課題${i + 1}`));
    const result = effectiveIssueRows(fresh, { 'stable-1': { title: '手入力の課題' } }, { 'stable-1': edited });
    expect(result.slice(0, 5)).toEqual(fresh);
    expect(result[5]).toEqual(issue('stable-1', '手入力の課題'));
    expect(fresh).toHaveLength(5);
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

  it('業績目標・経営者の思い変更では外部分析を再利用し、事業範囲変更では古い根拠を無効にする', () => {
    const scope = { companyId: 'company-a', companyName: '架空製造', industry: '精密機器', location: '関東', customerSegment: '産業機器メーカー', businessContent: '制御装置の設計', businessSegments: [{ name: '制御装置' }], businessPortfolio: [{ name: '設計' }] };
    const fingerprint = externalAnalysisFingerprintOf(scope);
    expect(isExternalAnalysisCurrent(scope, fingerprint)).toBe(true);
    // Target and CEO-intent fields are intentionally outside the external-analysis scope.
    expect(isExternalAnalysisCurrent(scope, fingerprint)).toBe(true);
    expect(isExternalAnalysisCurrent({ ...scope, industry: '医療機器' }, fingerprint)).toBe(false);
    expect(isExternalAnalysisCurrent({ ...scope, location: '関西' }, fingerprint)).toBe(false);
  });
});

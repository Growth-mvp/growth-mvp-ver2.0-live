import type { OperationProposal } from './instruction';
import { proposalBlockReason, proposalRequiredRole, proposalStaleReason } from './guard';

const INTENT: OperationProposal = {
  kind: 'stage2.ceoIntent',
  pathname: '/stage2',
  companyId: 'company-1',
  strategyId: 'strategy-1',
  before: '原点',
  addition: '地域',
};

const REVENUE: OperationProposal = {
  kind: 'stage1.revenue',
  pathname: '/stage1',
  companyId: 'company-1',
  strategyId: 'strategy-1',
  year: 2025,
  beforeYen: 190_000_000,
  afterYen: 160_000_000,
};

const SAME: { companyId: string; strategyId: string; pathname: string; dirty: boolean } = {
  companyId: 'company-1',
  strategyId: 'strategy-1',
  pathname: '/stage2',
  dirty: false,
};

describe('proposalBlockReason', () => {
  it('対象が同じで未保存の変更がなければ通す', () => {
    expect(proposalBlockReason(INTENT, SAME)).toBeNull();
  });

  it('会社が切り替わった入力案は破棄する', () => {
    expect(proposalBlockReason(INTENT, { ...SAME, companyId: 'company-2' })).toEqual(expect.objectContaining({ discard: true }));
  });

  it('戦略が違う入力案は破棄する', () => {
    expect(proposalBlockReason(INTENT, { ...SAME, strategyId: 'strategy-2' })).toEqual(expect.objectContaining({ discard: true }));
  });

  it('画面が変わった入力案は破棄する', () => {
    expect(proposalBlockReason(INTENT, { ...SAME, pathname: '/stage1' })).toEqual(expect.objectContaining({ discard: true }));
  });

  it('未保存の変更があれば保存を止めるが、入力案は残す', () => {
    expect(proposalBlockReason(INTENT, { ...SAME, dirty: true })).toEqual(expect.objectContaining({ discard: false }));
  });
});

describe('proposalStaleReason', () => {
  it('作成後に「経営者の思い」が変わっていれば保存しない', () => {
    expect(proposalStaleReason(INTENT, { ceoIntent: '原点' })).toBeNull();
    expect(proposalStaleReason(INTENT, { ceoIntent: '別の文' })).toEqual(expect.objectContaining({ discard: true }));
  });

  it('作成後に売上高が変わっていれば保存しない', () => {
    expect(proposalStaleReason(REVENUE, { revenueYen: 190_000_000 })).toBeNull();
    expect(proposalStaleReason(REVENUE, { revenueYen: 175_000_000 })).toEqual(expect.objectContaining({ discard: true }));
  });

  it('未登録だった年度は、未登録のままなら通す', () => {
    const fresh: OperationProposal = { ...REVENUE, beforeYen: null };
    expect(proposalStaleReason(fresh, { revenueYen: null })).toBeNull();
  });
});

describe('proposalRequiredRole', () => {
  it('STAGE2 は管理者、STAGE1 の財務は管理職以上', () => {
    expect(proposalRequiredRole(INTENT)).toBe('admin');
    expect(proposalRequiredRole(REVENUE)).toBe('manager');
  });
});

describe('STAGE3 の6問の入力案', () => {
  const QUESTION: OperationProposal = {
    kind: 'stage3.question',
    pathname: '/cascade',
    companyId: 'company-1',
    strategyId: 'strategy-1',
    departmentName: '宅配事業',
    stepNumber: 1,
    question: '地域の配送需要はどこにあるか',
    before: '',
    answer: '地域の配送需要を取り込む',
  };

  it('管理職以上で承認する', () => {
    expect(proposalRequiredRole(QUESTION)).toBe('manager');
  });

  it('作成後に回答が変わっていれば保存しない', () => {
    expect(proposalStaleReason(QUESTION, { stage3Answer: '' })).toBeNull();
    expect(proposalStaleReason(QUESTION, { stage3Answer: '別の回答' })).toEqual(expect.objectContaining({ discard: true }));
  });

  it('対象の画面が変わったら破棄する', () => {
    expect(proposalBlockReason(QUESTION, { ...SAME, pathname: '/cascade' })).toBeNull();
    expect(proposalBlockReason(QUESTION, { ...SAME, pathname: '/okr' })).toEqual(expect.objectContaining({ discard: true }));
  });
});

describe('STAGE3 ミッションの作業版入力案', () => {
  const MISSION: OperationProposal = {
    kind: 'stage3.mission', pathname: '/cascade', companyId: 'company-1', strategyId: 'strategy-1',
    expectedRevision: 3, departmentName: '宅配事業', departmentKey: 'id:d1',
    before: '地域へ新聞を届ける', after: '地域の生活インフラを支える',
  };
  it('承認前に対象のミッションが変わっていれば破棄する', () => {
    expect(proposalStaleReason(MISSION, { stage3Mission: '地域へ新聞を届ける' })).toBeNull();
    expect(proposalStaleReason(MISSION, { stage3Mission: '別のミッション' })).toEqual(expect.objectContaining({ discard: true }));
  });
});

describe('STAGE3 全社戦略における役割の作業版入力案', () => {
  const ROLE: OperationProposal = {
    kind: 'stage3.workField', pathname: '/cascade', companyId: 'company-1', strategyId: 'strategy-1',
    expectedRevision: 3, departmentName: '宅配事業', departmentKey: 'id:d1', item: 'strategicRole',
    itemLabel: '全社戦略における役割', before: '地域の情報を届ける', after: '地域物流の改善を担う',
  };
  it('管理職以上に限定し、承認時に対象値と画面を再確認する', () => {
    expect(proposalRequiredRole(ROLE)).toBe('manager');
    expect(proposalStaleReason(ROLE, { stage3WorkField: '地域の情報を届ける' })).toBeNull();
    expect(proposalStaleReason(ROLE, { stage3WorkField: '変更済み' })?.discard).toBe(true);
    expect(proposalBlockReason(ROLE, { ...SAME, pathname: '/stage1' })?.discard).toBe(true);
  });
});

describe('STAGE3 重点課題の作業版追加案', () => {
  const ISSUE_ADD: OperationProposal = {
    kind: 'stage3.keyIssueAdd', pathname: '/cascade', companyId: 'company-1', strategyId: 'strategy-1',
    expectedRevision: 3, departmentName: '宅配事業', departmentKey: 'id:d1',
    before: ['顧客の小口需要に応える'], addition: '配送時間を選べるサービスを提供する',
  };
  it('管理職以上に限定し、承認時に既存リストを再確認する', () => {
    expect(proposalRequiredRole(ISSUE_ADD)).toBe('manager');
    expect(proposalStaleReason(ISSUE_ADD, { stage3KeyIssues: ['顧客の小口需要に応える'] })).toBeNull();
    expect(proposalStaleReason(ISSUE_ADD, { stage3KeyIssues: ['別の課題'] })?.discard).toBe(true);
    expect(proposalBlockReason(ISSUE_ADD, { ...SAME, pathname: '/stage1' })?.discard).toBe(true);
  });
});

describe('proposalStaleReason：STAGE1 経営課題の追加', () => {
  const ISSUE: OperationProposal = {
    kind: 'stage1.issue',
    pathname: '/stage1',
    companyId: 'company-1',
    strategyId: 'strategy-1',
    beforeTitles: ['既存顧客の離脱が増えている'],
    title: '新規顧客の獲得が鈍い',
    description: '',
  };

  it('作成後も経営課題が同じなら通す', () => {
    expect(proposalStaleReason(ISSUE, { stage1IssueTitles: ['既存顧客の離脱が増えている'] })).toBeNull();
  });

  it('作成後に経営課題が増減・変更されていれば、保存せず破棄する', () => {
    const added = proposalStaleReason(ISSUE, { stage1IssueTitles: ['既存顧客の離脱が増えている', '別の課題'] });
    expect(added).toEqual({ message: '入力案を作った後に経営課題が変わったため、保存しません。もう一度指示してください。', discard: true });
    expect(proposalStaleReason(ISSUE, { stage1IssueTitles: [] })?.discard).toBe(true);
    expect(proposalStaleReason(ISSUE, { stage1IssueTitles: ['変わった課題'] })?.discard).toBe(true);
  });

  it('経営課題の追加は、管理職以上の操作', () => {
    expect(proposalRequiredRole(ISSUE)).toBe('manager');
  });
});

describe('stage5.kr の照合（承認の前に実績が変わっていたら保存しない）', () => {
  const KR: OperationProposal = {
    kind: 'stage5.kr',
    pathname: '/execution',
    companyId: 'c',
    strategyId: 's',
    projectId: 'p',
    departmentName: '部門',
    projectTitle: '案件',
    krId: 'k',
    krLabel: '送付件数',
    unit: '件',
    asOf: '2026-03',
    value: 12,
    beforeKey: '|',
    beforeValue: null,
    beforeAsOf: null,
  };
  it('入力案を作った時点と実績が同じなら通す', () => {
    expect(proposalStaleReason(KR, { stage5KrKey: '|' })).toBeNull();
  });
  it('実績が変わっていたら、破棄する', () => {
    expect(proposalStaleReason(KR, { stage5KrKey: '99|2026-04' })?.discard).toBe(true);
  });
});

describe('stage6.input の照合と権限', () => {
  const STAGE6: OperationProposal = {
    kind: 'stage6.input', pathname: '/stage6', companyId: 'c', strategyId: 's',
    field: 'targetRevenueYen', label: '目標売上', beforeValue: null, value: 100_000_000,
  };
  it('管理職以上に限定し、条件が変わった入力案は破棄する', () => {
    expect(proposalRequiredRole(STAGE6)).toBe('manager');
    expect(proposalStaleReason(STAGE6, { stage6InputValue: null })).toBeNull();
    expect(proposalStaleReason(STAGE6, { stage6InputValue: 80_000_000 })?.discard).toBe(true);
  });
});

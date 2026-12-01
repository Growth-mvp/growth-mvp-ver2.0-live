import { judgeCompanion, type CompanionSnapshot } from './companionEngine';
import { buildCompanionSnapshot, type CompanionStoreFacts } from './companionSnapshot';

const READY: CompanionSnapshot = {
  ready: true,
  companyId: 'co-a',
  strategyId: 'st-a',
  role: 'admin',
  currentPath: '/stage1',
  dirty: false,
  companyNameEntered: true,
  financeEntered: true,
  issueCount: 1,
  stage2Started: true,
  stage2Generated: true,
  stage2Known: true,
  stage2Confirmed: true,
  stage2Pending: false,
  departmentCount: 2,
  projectCount: 3,
  stage3Status: 'confirmed',
  stage4Plans: { activeProjects: 3, notPlanned: 0, saved: 0, adopted: 0, started: 3 },
  execution: null,
};

const NO_PROBLEM = {
  cashShortfalls: 0, targetGaps: 0, krMissed: 0, krUnregistered: 0, krAchieved: 0, stalledActions: 0, planGaps: 0,
};

describe('進行と操作の判定（プログラムで決定する）', () => {
  it('保存されていない変更があれば、次の判定より先に保存を案内する（保存済みと未保存を区別する）', () => {
    const a = judgeCompanion({ ...READY, dirty: true, companyNameEntered: false });
    expect(a?.key).toBe('SAVE_PENDING:co-a:st-a');
    expect(a?.title).toBe('未保存の変更があります');
    expect(a?.steps.length).toBeGreaterThan(0);
  });

  it.each([
    ['会社名が未入力', { companyNameEntered: false }, 'ENTER_COMPANY_NAME', 'stage1.company-name'],
    ['財務データが未入力', { financeEntered: false }, 'ENTER_FINANCE', 'common.attach-documents'],
    ['論点が0件', { issueCount: 0, stage2Started: false }, 'ADD_ISSUE', 'stage1.add-issue'],
    ['STAGE2へ未着手', { stage2Started: false, stage2Generated: false, stage2Confirmed: false }, 'GO_STAGE2', 'stage1.go-to-stage2'],
    ['経営戦略が未生成', { stage2Generated: false, stage2Confirmed: false }, 'STAGE2_GENERATE', 'stage2.generate-final'],
    ['経営戦略が未確定', { stage2Confirmed: false }, 'STAGE2_CONFIRM', 'stage2.commit-final-strategy'],
    ['確定後の変更が未反映', { stage2Pending: true }, 'STAGE2_PENDING', 'stage2.commit-final-strategy'],
    ['事業・部門が未追加', { departmentCount: 0, projectCount: 0, stage3Status: 'not_started', stage4Plans: null }, 'STAGE3_ADD_DEPARTMENT', 'stage3.add-department'],
    ['重点プロジェクトが未選択', { projectCount: 0, stage3Status: 'not_started', stage4Plans: null }, 'STAGE3_PROJECT', 'stage3.generate-department-draft'],
    ['部門の戦略書が作業中', { stage3Status: 'in_progress', stage4Plans: null }, 'STAGE3_CONFIRM', 'stage3.confirm-strategy-book'],
    ['部門の戦略書が未着手', { stage3Status: 'not_started', stage4Plans: null }, 'STAGE3_CONFIRM', 'stage3.confirm-strategy-book'],
    ['実行計画が一部未作成', { stage4Plans: { activeProjects: 3, notPlanned: 1, saved: 0, adopted: 0, started: 2 } }, 'STAGE4_PLAN', 'stage4.generate-plan'],
    ['実行計画が未採用', { stage4Plans: { activeProjects: 2, notPlanned: 0, saved: 2, adopted: 0, started: 0 } }, 'STAGE4_ADOPT', 'stage4.adopt-plan'],
    ['一部だけ開始し、残りは採用済み', { stage4Plans: { activeProjects: 3, notPlanned: 0, saved: 0, adopted: 1, started: 2 } }, 'STAGE4_START', 'stage4.start-execution'],
  ])('%s → %s を案内する（操作手順は登録簿から）', (_label, patch, id, opId) => {
    const a = judgeCompanion({ ...READY, ...(patch as Partial<CompanionSnapshot>) });
    expect(a?.key.startsWith(`${id}:`)).toBe(true);
    expect(a?.kind).toBe('progress');
    expect(a?.steps.length).toBeGreaterThan(0);
    expect(opId).toBeTruthy();
  });

  it('すべて完了していれば、案内しない（全施策が開始済みを含む）', () => {
    expect(judgeCompanion(READY)).toBeNull();
    expect(judgeCompanion({ ...READY, stage4Plans: { activeProjects: 0, notPlanned: 0, saved: 0, adopted: 0, started: 0 } })).toBeNull();
  });

  it('STAGE2の状態を取得できていなければ、確定より先の段階を推測で案内しない', () => {
    expect(judgeCompanion({ ...READY, stage2Known: false, stage2Confirmed: false })).toBeNull();
  });

  it('STAGE3・4の状態を取得できていなければ、その先の段階を推測で案内しない', () => {
    expect(judgeCompanion({ ...READY, stage3Status: 'unknown' })).toBeNull();
    expect(judgeCompanion({ ...READY, stage4Plans: null })).toBeNull();
  });

  it('保存データを読めていない（ready=false）ときは、何も判定しない（未入力と誤認しない）', () => {
    expect(judgeCompanion({ ...READY, ready: false, companyNameEntered: false })).toBeNull();
  });

  it('編集権限がない利用者には、編集は管理者・管理職が行うと添える', () => {
    const a = judgeCompanion({ ...READY, role: 'member', issueCount: 0, stage2Started: false });
    expect(a?.canEdit).toBe(false);
    expect(a?.message).toContain('編集は管理者・管理職が行います');
  });

  it('案内の識別子は会社と戦略を含み、企業が違えば別の案内になる', () => {
    const a = judgeCompanion({ ...READY, issueCount: 0 });
    const b = judgeCompanion({ ...READY, issueCount: 0, companyId: 'co-b' });
    expect(a?.key).not.toBe(b?.key);
  });

  it.each([
    ['資金繰りの不足の見込み', { cashShortfalls: 1 }, 'EXEC_CASH', 'stage6.open-cashflow-tab'],
    ['経営目標の未達の見込み', { targetGaps: 1 }, 'EXEC_TARGET', 'stage6.open-target-tab'],
    ['実績が目標に届いていないKR', { krMissed: 2 }, 'EXEC_MISSED', 'stage5.open-project-execution-panel'],
    ['30日以上止まっている実施事項', { stalledActions: 1 }, 'EXEC_STALLED', 'stage5.save-progress'],
    ['計画との差', { planGaps: 1 }, 'EXEC_GAP', 'stage5.register-actuals'],
    ['実績が未登録のKR', { krUnregistered: 1 }, 'EXEC_UNREGISTERED', 'stage5.register-actuals'],
    ['順調なKR', { krAchieved: 2 }, 'EXEC_REFLECT', 'stage5.save-feedback'],
  ])('実行開始後の%sを案内する', (_label, patch, id, opId) => {
    const a = judgeCompanion({ ...READY, execution: { ...NO_PROBLEM, ...patch } });
    expect(a?.key.startsWith(`${id}:`)).toBe(true);
    expect(a?.steps.length).toBeGreaterThan(0);
    expect(opId).toBeTruthy();
  });

  it('実行の案内は、重大な資金・目標の見込みを最も優先し、未登録より前に出す', () => {
    const a = judgeCompanion({ ...READY, execution: { ...NO_PROBLEM, targetGaps: 1, krUnregistered: 3, stalledActions: 1 } });
    expect(a?.key.startsWith('EXEC_TARGET:')).toBe(true);
    const b = judgeCompanion({ ...READY, execution: { ...NO_PROBLEM, krUnregistered: 3, krAchieved: 2 } });
    expect(b?.key.startsWith('EXEC_UNREGISTERED:')).toBe(true);
  });

  it('未登録は未達として案内しない（問題が無く、実績の登録だけ無ければ、振り返りも出さない）', () => {
    expect(judgeCompanion({ ...READY, execution: { ...NO_PROBLEM } })).toBeNull();
    const a = judgeCompanion({ ...READY, execution: { ...NO_PROBLEM, krUnregistered: 1 } });
    expect(a?.key.startsWith('EXEC_UNREGISTERED:')).toBe(true);
    expect(a?.message).not.toContain('目標に届いていません');
  });

  it('実行の状態が取得できなければ、実行の案内は出さない', () => {
    expect(judgeCompanion({ ...READY, execution: null })).toBeNull();
  });

  it('実行の案内は、STAGE4の開始がまだ残っている間は出さない', () => {
    const a = judgeCompanion({
      ...READY,
      stage4Plans: { activeProjects: 3, notPlanned: 0, saved: 0, adopted: 1, started: 2 },
      execution: { ...NO_PROBLEM, krMissed: 1 },
    });
    expect(a?.key.startsWith('STAGE4_START:')).toBe(true);
  });

  it('事業・部門の追加を案内する文面は、戦略確定後に部門の役割を一緒に考える流れにする', () => {
    const a = judgeCompanion({ ...READY, departmentCount: 0, projectCount: 0, stage3Status: 'not_started', stage4Plans: null });
    expect(a?.message).toBe('御社の経営戦略が固まりましたね。この戦略を実現するために、各部門がどのような役割を果たすべきかを私から整理してお出しできます。まずは、部門の構成を教えていただけますか？');
  });

  it('実行計画の案内は、対象の件数を示す', () => {
    const a = judgeCompanion({ ...READY, stage4Plans: { activeProjects: 3, notPlanned: 0, saved: 0, adopted: 1, started: 2 } });
    expect(a?.message).toContain('開始がまだ1件');
    expect(a?.message).toContain('開始済みの施策は2件');
  });
});

describe('保存データの読み取り状態（取得できないものを未入力と誤認しない）', () => {
  const FACTS: CompanionStoreFacts = {
    progress: null,
    restoreReady: true,
    loaded: true,
    fetching: false,
    hasLoadError: false,
    storeCompanyId: 'co-a',
    strategyId: 'st-a',
    dirty: false,
    currentPath: '/stage1',
    companyName: '株式会社テスト',
    financePL: [{ year: 2025, revenue: 1000, operatingIncome: 50 }],
    stage1Issues: [],
    answers12: [],
    finalStory: [],
    finalStoryDraft: [],
    finalStoryEdited: [],
    finalStoryFinal: [],
    departments: [],
    userId: 'user-1',
    userCompanyId: 'co-a',
    role: 'admin',
  };

  it('読み込みが完了し、会社が一致していれば判定できる', () => {
    expect(buildCompanionSnapshot(FACTS).ready).toBe(true);
  });

  it.each([
    ['読み込み中', { restoreReady: false }],
    ['読み込み未完了', { loaded: false }],
    ['サーバーから再取得中', { fetching: true }],
    ['読み込みに失敗', { hasLoadError: true }],
    ['ストアの会社が画面の会社と違う（切替中）', { storeCompanyId: 'co-old' }],
    ['戦略IDがない', { strategyId: null }],
    ['権限が判定できない', { role: null }],
    ['財務データが読み込まれていない', { financePL: undefined }],
    ['事業・部門が読み込まれていない', { departments: undefined }],
  ])('%s のときは判定しない', (_label, patch) => {
    const snap = buildCompanionSnapshot({ ...FACTS, ...(patch as Partial<CompanionStoreFacts>) });
    expect(snap.ready).toBe(false);
    expect(judgeCompanion(snap)).toBeNull();
  });

  it('論点・STAGE2の作成状態は保存済みの値から読み、確定・STAGE3・4は取得した進行状態から読む', () => {
    const snap = buildCompanionSnapshot({
      ...FACTS,
      stage1Issues: [{}, {}],
      answers12: [{ id: 'ch0-q1', answer: '回答あり' }],
      finalStory: [{ title: '危機' }],
      departments: [{ name: '営業部', projects: [{ title: 'A' }, { title: 'B' }] }],
      progress: {
        stage2: 'confirmed',
        stage2Pending: false,
        stage3: 'in_progress',
        plans: { activeProjects: 2, notPlanned: 1, saved: 0, adopted: 0, started: 1 },
        execution: null,
      },
    });
    expect(snap.issueCount).toBe(2);
    expect(snap.stage2Started).toBe(true);
    expect(snap.stage2Generated).toBe(true);
    expect(snap.stage2Known).toBe(true);
    expect(snap.stage2Confirmed).toBe(true);
    expect(snap.departmentCount).toBe(1);
    expect(snap.projectCount).toBe(2);
    expect(snap.stage3Status).toBe('in_progress');
    expect(snap.stage4Plans?.notPlanned).toBe(1);
  });

  it('旧データの戦略ブリッジや planStatus だけでは、STAGE2の確定・STAGE3の確定・STAGE4の開始と判定しない', () => {
    const snap = buildCompanionSnapshot({
      ...FACTS,
      finalStory: [{ title: '危機' }],
      departments: [{ name: '営業部', projects: [{ title: 'A', planStatus: 'approved' }] }],
    });
    expect(snap.stage2Known).toBe(false);
    expect(snap.stage2Confirmed).toBe(false);
    expect(snap.stage3Status).toBe('unknown');
    expect(snap.stage4Plans).toBeNull();
  });

  it('STAGE2の確定状態が取得できた場合、確定と未確定を区別する', () => {
    const snap = buildCompanionSnapshot({ ...FACTS, progress: { stage2: 'not_confirmed', stage2Pending: false, stage3: 'unknown', plans: null, execution: null } });
    expect(snap.stage2Known).toBe(true);
    expect(snap.stage2Confirmed).toBe(false);
  });

  it('空白だけの会社名は未入力として扱う', () => {
    expect(buildCompanionSnapshot({ ...FACTS, companyName: '   ' }).companyNameEntered).toBe(false);
  });
});

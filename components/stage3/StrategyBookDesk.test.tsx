/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { emptyWorkspaceState, planBasisKey, type WorkspaceState } from '@/lib/cascade/stage3StrategyBook';
import type { Department } from '@/types/strategy';
import type { StrategyBookGate } from './StrategyBookDesk';

const mockAuthFetchJson = jest.fn();
jest.doMock('@/utils/authFetch', () => ({
  authFetchJson: (...args: unknown[]) => mockAuthFetchJson(...args),
  AuthFetchError: class AuthFetchError extends Error {
    bodyText?: string;
  },
}));
jest.doMock('@/hooks/useConsultFocus', () => ({ useConsultFocus: () => undefined }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { StrategyBookDesk } = require('./StrategyBookDesk') as typeof import('./StrategyBookDesk');

const DEPT = { name: '営業部', mission: '顧客を広げる', projects: [] } as unknown as Department;
const DEPT_KEY = 'name:営業部';

function stateWithRegeneratedDraft(): WorkspaceState {
  const initial = {
    draftId: 'draft-initial1',
    kind: 'initial',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    departments: [{ ...DEPT }],
    newProjects: [],
    generatedDepartmentKeys: [DEPT_KEY],
  };
  const regenerated = {
    draftId: 'draft-regen1',
    kind: 'regenerated',
    version: 2,
    createdAt: '2026-01-02T00:00:00.000Z',
    departments: [{ ...DEPT }],
    newProjects: [
      {
        candidateId: 'np-1',
        departmentKey: DEPT_KEY,
        project: { title: '新規A', reason: '理由', hypothesis: '仮説', description: '内容' },
      },
    ],
    generatedDepartmentKeys: [DEPT_KEY],
  };
  return {
    ...emptyWorkspaceState(),
    drafts: [initial, regenerated],
    projectSelections: [
      { departmentKey: DEPT_KEY, departmentName: '営業部', candidateId: 'np-1', title: '新規A', decision: 'pending' },
    ],
  } as unknown as WorkspaceState;
}

function serverResponse(state: WorkspaceState) {
  return {
    ok: true,
    version: 5,
    state,
    legacySettled: { applied: 0, discarded: 0 },
    revision: 1,
    stage2Status: 'confirmed',
    companyStrategy: '全社戦略',
  };
}

const gate: () => StrategyBookGate = () => ({ ok: true, companyId: 'c1', strategyId: 's1', revision: 1 });

function renderDesk(departments: unknown[] = [DEPT]) {
  return render(
    <StrategyBookDesk
      departments={departments as never}
      canEdit
      canManageDepartments={false}
      getWriteGate={gate}
      readCompanyId="c1"
      readStrategyId="s1"
      generateDepartment={jest.fn(async () => null)}
      renderSixQuestions={() => null}
      onConfirmed={jest.fn()}
      onExportDepartment={jest.fn(async () => undefined)}
      onAddDepartment={jest.fn(async () => true)}
      onRenameDepartment={jest.fn(async () => true)}
      onDeleteDepartment={jest.fn(async () => true)}
    />,
  );
}

function mockServer(state: WorkspaceState) {
  mockAuthFetchJson.mockReset();
  mockAuthFetchJson.mockImplementation(async (_url: string, init?: { method?: string }) => {
    if (init?.method === 'PUT') return { ok: true, version: 6 };
    return serverResponse(state);
  });
}

function putBodies(): Array<{ state: WorkspaceState }> {
  return mockAuthFetchJson.mock.calls
    .filter(([, init]) => (init as { method?: string } | undefined)?.method === 'PUT')
    .map(([, init]) => (init as { json: { state: WorkspaceState } }).json);
}

describe('STEP4の重点プロジェクトの採否', () => {
  it('採用を押すと、その判断を保存へ送る', async () => {
    mockServer(stateWithRegeneratedDraft());
    renderDesk();

    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP4：/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^STEP4：/ }));

    const title = await screen.findByText('新規A');
    const card = title.closest('div.rounded-xl') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: '採用する' }));

    await waitFor(() => expect(putBodies()).toHaveLength(1));
    expect(putBodies()[0].state.projectSelections[0].decision).toBe('applied');
  });

  it('書き込みを待つ理由がある間は採否を押せず、理由を出す', async () => {
    mockServer(stateWithRegeneratedDraft());
    render(
      <StrategyBookDesk
        departments={[DEPT]}
        canEdit
        canManageDepartments={false}
        getWriteGate={() => ({ ok: false, reason: '未保存の変更があるため、保存を完了してから操作してください。' })}
        readCompanyId="c1"
        readStrategyId="s1"
        generateDepartment={jest.fn(async () => null)}
        renderSixQuestions={() => null}
        onConfirmed={jest.fn()}
        onExportDepartment={jest.fn(async () => undefined)}
        onAddDepartment={jest.fn(async () => true)}
        onRenameDepartment={jest.fn(async () => true)}
        onDeleteDepartment={jest.fn(async () => true)}
      />,
    );
    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP4：/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^STEP4：/ }));
    const card = (await screen.findByText('新規A')).closest('div.rounded-xl') as HTMLElement;
    expect((within(card).getByRole('button', { name: '採用する' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/未保存の変更があるため、保存を完了してから操作してください/)).toBeTruthy();
  });
});

const OTHER_DEPT = { name: '開発部', mission: '製品を届ける', projects: [] } as unknown as Department;
const OTHER_KEY = 'name:開発部';
const LONG_PROPOSAL = '第一に、営業部と開発部の計画が同じ顧客を狙っています。第二に、役割を分けると両方の成果が上がります。第三に、四半期ごとに見直す必要があります。';

function stateWithAnalysis(options: { withProposal: boolean; analysis: boolean }): WorkspaceState {
  const base = stateWithRegeneratedDraft();
  const draftWithOther = (draft: Record<string, unknown>) => ({
    ...draft,
    departments: [{ ...DEPT }, { ...OTHER_DEPT }],
    generatedDepartmentKeys: [DEPT_KEY, OTHER_KEY],
  });
  const drafts = base.drafts.map((d) => draftWithOther(d as unknown as Record<string, unknown>));
  const candidate = {
    id: 'adj-1',
    kind: 'duplicate',
    title: '顧客の重複',
    summary: '同じ顧客を狙っています。',
    dialogueTopics: ['役割の分担'],
    departments: [
      { departmentKey: DEPT_KEY, name: '営業部' },
      { departmentKey: OTHER_KEY, name: '開発部' },
    ],
    planRefs: [{ departmentKey: DEPT_KEY, projectId: 'p1', departmentName: '営業部', projectTitle: '新規A' }],
  };
  return {
    ...base,
    drafts,
    analysis: options.analysis
      ? {
          draftId: 'draft-regen1',
          draftVersion: 2,
          createdAt: '2026-01-03T00:00:00.000Z',
          candidates: [candidate],
          rejectedCandidates: 0,
          rejectedReferences: 0,
          outdated: false,
        }
      : null,
    adjustmentProposals: options.withProposal
      ? [{ candidateId: 'adj-1', proposal: LONG_PROPOSAL, changes: [] }]
      : [],
  } as unknown as WorkspaceState;
}

function renderWithOtherDept(state: WorkspaceState) {
  mockServer(state);
  renderDesk([DEPT, OTHER_DEPT]);
}

describe('確定条件（課題10）', () => {
  it('2部門以上で部門間調整が未分析なら、確定ボタンを押せず理由を出す', async () => {
    renderWithOtherDept(stateWithAnalysis({ withProposal: false, analysis: false }));
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    const button = await screen.findByRole('button', { name: '戦略書を確定する' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText(/部門間の調整がまだ分析されていません/)).toBeTruthy();
  });

  it('分析済みで調整候補が0件なら、確定ボタンを押せる', async () => {
    const state = stateWithAnalysis({ withProposal: false, analysis: true });
    (state.analysis as unknown as { candidates: unknown[] }).candidates = [];
    renderWithOtherDept(state);
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    const button = await screen.findByRole('button', { name: '戦略書を確定する' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  });
});

describe('部門間調整の表示（課題12・15）', () => {
  it('AI調整案は途中で切らずに全文を表示する', async () => {
    renderWithOtherDept(stateWithAnalysis({ withProposal: true, analysis: true }));
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    await screen.findByText(LONG_PROPOSAL, { selector: 'p.leading-6' });
    expect(document.querySelector('p.leading-6')?.textContent).toBe(LONG_PROPOSAL);
  });

  it('AI調整案の生成直後に、採用する・採用しないを押せる', async () => {
    renderWithOtherDept(stateWithAnalysis({ withProposal: true, analysis: true }));
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    const adopt = await screen.findByRole('button', { name: '採用する' });
    await waitFor(() => expect((adopt as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(adopt);
    await waitFor(() => expect(putBodies()).toHaveLength(1));
  });
});

describe('6問の未回答・回答変更後の再生成（課題4）', () => {
  it('回答を保存してから再生成し、書き込みゲートで止めない', async () => {
    const state = stateWithRegeneratedDraft();
    (state as unknown as { drafts: unknown[] }).drafts = [state.drafts[0]];
    mockServer(state);
    let saved = false;
    const prepareRegeneration = jest.fn(async () => {
      saved = true;
      return { ok: true as const };
    });
    const generateDepartment = jest.fn(async () => null);
    render(
      <StrategyBookDesk
        departments={[DEPT]}
        canEdit
        canManageDepartments={false}
        getWriteGate={() =>
          saved ? { ok: true, companyId: 'c1', strategyId: 's1', revision: 1 } : { ok: false, reason: '未保存の変更があります' }
        }
        readCompanyId="c1"
        readStrategyId="s1"
        generateDepartment={generateDepartment}
        prepareRegeneration={prepareRegeneration}
        renderSixQuestions={() => null}
        onConfirmed={jest.fn()}
        onExportDepartment={jest.fn(async () => undefined)}
        onAddDepartment={jest.fn(async () => true)}
        onRenameDepartment={jest.fn(async () => true)}
        onDeleteDepartment={jest.fn(async () => true)}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'STEP2へ進む' }));
    fireEvent.click(await screen.findByRole('button', { name: '戦略書を再生成' }));

    await waitFor(() => expect(generateDepartment).toHaveBeenCalledTimes(1));
    expect(prepareRegeneration).toHaveBeenCalledTimes(1);
  });
});

describe('手動でプロジェクトを追加（課題No.13）と離脱時の警告（第1弾の残存リスク）', () => {
  it('名称を入れて追加すると、候補として保存され、採否は未判断になる', async () => {
    mockServer(stateWithRegeneratedDraft());
    renderDesk();
    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP4：/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^STEP4：/ }));
    fireEvent.click(await screen.findByRole('button', { name: '＋ プロジェクトを追加' }));
    const nameInput = screen.getByLabelText(/プロジェクト名（必須）/) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '手動の新規案' } });
    fireEvent.click(screen.getByRole('button', { name: '追加する' }));

    await waitFor(() => expect(putBodies()).toHaveLength(1));
    const saved = putBodies()[0].state;
    const manual = saved.drafts[saved.drafts.length - 1].newProjects.find((np) => (np.project as { title?: string }).title === '手動の新規案');
    expect(manual?.origin).toBe('manual');
    expect(saved.projectSelections.find((s) => s.title === '手動の新規案')?.decision).toBe('pending');
  });

  it('未保存の編集があるとき、ページを離れる前に警告する', async () => {
    mockServer(stateWithRegeneratedDraft());
    renderDesk();
    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP4：/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^STEP4：/ }));
    fireEvent.click(await screen.findByRole('button', { name: '＋ プロジェクトを追加' }));
    fireEvent.change(screen.getByLabelText(/プロジェクト名（必須）/), { target: { value: '入力途中' } });

    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe('再生成の後は、部門間の分析を自動で始めない（課題No.3・18・29）', () => {
  it('保存が済んだら再生成した戦略書を表示し、部門間の分析は利用者が「部門間の調整」タブから行うと案内する', async () => {
    const state = stateWithRegeneratedDraft();
    (state as unknown as { drafts: unknown[] }).drafts = [state.drafts[0]];
    mockAuthFetchJson.mockReset();
    mockAuthFetchJson.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'PUT') return { ok: true, version: 6 };
      if (String(url).includes('/adjustment/analyze')) return new Promise(() => undefined);
      return serverResponse(state);
    });
    render(
      <StrategyBookDesk
        departments={[DEPT, OTHER_DEPT]}
        canEdit
        canManageDepartments={false}
        getWriteGate={gate}
        readCompanyId="c1"
        readStrategyId="s1"
        generateDepartment={jest.fn(async () => ({ projects: [], proposals: [] }))}
        prepareRegeneration={jest.fn(async () => ({ ok: true as const }))}
        renderSixQuestions={() => null}
        onConfirmed={jest.fn()}
        onExportDepartment={jest.fn(async () => undefined)}
        onAddDepartment={jest.fn(async () => true)}
        onRenameDepartment={jest.fn(async () => true)}
        onDeleteDepartment={jest.fn(async () => true)}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'STEP2へ進む' }));
    fireEvent.click(await screen.findByRole('button', { name: '戦略書を再生成' }));

    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP3：/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/「部門間の調整」タブで分析できます/)).toBeNull();
    expect(screen.queryByText(/部門間の戦略や役割の整合性を確認しています/)).toBeNull();
    const analyzeCalls = mockAuthFetchJson.mock.calls.filter(([url]) => String(url).includes('/adjustment/analyze'));
    expect(analyzeCalls).toHaveLength(0);
  });
});

describe('事業・部門の追加ボタン（課題8）', () => {
  it('追加の入口は1つだけ', async () => {
    mockServer(stateWithRegeneratedDraft());
    render(
      <StrategyBookDesk
        departments={[]}
        canEdit
        canManageDepartments
        getWriteGate={gate}
        readCompanyId="c1"
        readStrategyId="s1"
        generateDepartment={jest.fn(async () => null)}
        renderSixQuestions={() => null}
        onConfirmed={jest.fn()}
        onExportDepartment={jest.fn(async () => undefined)}
        onAddDepartment={jest.fn(async () => true)}
        onRenameDepartment={jest.fn(async () => true)}
        onDeleteDepartment={jest.fn(async () => true)}
      />,
    );
    await screen.findByRole('button', { name: '事業・部門の追加・管理' });
    expect(screen.queryAllByRole('button', { name: /事業・部門を追加する/ })).toHaveLength(0);
  });
});

function confirmedState(): WorkspaceState {
  const base = stateWithRegeneratedDraft();
  return {
    ...base,
    status: 'confirmed',
    confirmed: { confirmedAt: '2026-11-25T00:00:00.000Z', appliedCount: 0 },
    projectSelections: [{ ...base.projectSelections[0], decision: 'deferred' }],
    confirmedJudgments: [
      {
        kind: 'project',
        departmentKey: DEPT_KEY,
        departmentName: '営業部',
        itemId: 'np-1',
        title: '新規A',
        decision: 'adopted',
        draftVersion: 2,
        confirmedAt: '2026-11-25T00:00:00.000Z',
      },
    ],
  } as WorkspaceState;
}

describe('確定後の表示', () => {
  it('確定済みのSTEP4は確定完了画面を出し、採用0件の誤った警告を出さない', async () => {
    mockServer(confirmedState());
    renderDesk();
    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP4：/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^STEP4：/ }));
    expect(await screen.findByText('事業・部門戦略が確定しました')).toBeTruthy();
    expect(screen.queryByText(/採用するプロジェクトが0件です/)).toBeNull();
    expect(screen.getByText('新規A')).toBeTruthy();
    expect(screen.getByText(/：採用$/)).toBeTruthy();
  });

  it('STEP3を行き来しても、確定版と過去の草案を区別して表示し、確定状態は変えない', async () => {
    mockServer(confirmedState());
    renderDesk();
    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP3：/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^STEP3：/ }));
    expect(await screen.findByText(/版 2・確定版/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^STEP4：/ }));
    expect(await screen.findByText('事業・部門戦略が確定しました')).toBeTruthy();
    expect(putBodies()).toHaveLength(0);
  });

  it('採否を変更する操作で採否画面を開き、既存の採否ボタンを使える', async () => {
    mockServer(confirmedState());
    renderDesk();
    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP4：/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^STEP4：/ }));
    fireEvent.click(await screen.findByRole('button', { name: '採否を変更する' }));
    const card = (await screen.findByText('新規A')).closest('div.rounded-xl') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: '採用しない' }));
    await waitFor(() => expect(putBodies()).toHaveLength(1));
    expect(putBodies()[0].state.projectSelections[0].decision).toBe('discarded');
    expect(putBodies()[0].state.status).toBe('draft');
  });
});

describe('初回の部門間調整が0件のときの再検証（確定の詰まり）', () => {
  function stateWithoutInitialCandidates(verificationCandidates: number, decisions?: Record<string, 'adopted' | 'rejected'>): WorkspaceState {
    const base = stateWithAnalysis({ withProposal: false, analysis: true });
    const withoutCandidates = {
      ...base,
      analysis: { ...(base.analysis as object), candidates: [] },
    } as unknown as WorkspaceState;
    const candidates = Array.from({ length: verificationCandidates }, (_, i) => ({
      id: `vr-${i + 1}`,
      kind: 'duplicate',
      title: `再検証の候補${i + 1}`,
      summary: '同じ顧客を狙っています。',
      dialogueTopics: ['役割の分担'],
      departments: [
        { departmentKey: DEPT_KEY, name: '営業部' },
        { departmentKey: OTHER_KEY, name: '開発部' },
      ],
      planRefs: [{ departmentKey: DEPT_KEY, projectId: `p${i + 1}`, departmentName: '営業部', projectTitle: `新規${i + 1}` }],
    }));
    return {
      ...withoutCandidates,
      verification: {
        basisKey: planBasisKey(withoutCandidates),
        createdAt: '2026-01-04T00:00:00.000Z',
        changeCount: 1,
        rejectedCount: 0,
        candidates,
        round: 1,
      },
      verificationDecisions: decisions ?? {},
    } as unknown as WorkspaceState;
  }

  it('再検証で候補が見つかったら、採否を選べて最終確認へ進むボタンを出す。判断前は確定できない', async () => {
    renderWithOtherDept(stateWithoutInitialCandidates(2));
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    expect(await screen.findByText('再検証の候補1')).toBeTruthy();
    expect(screen.getByText('再検証の候補2')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '採用する' }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: '最終確認へ進む' })).toBeTruthy();
    const confirm = await screen.findByRole('button', { name: '戦略書を確定する' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
  });

  it('再検証の候補をすべて判断したら、0件の初回でも確定できる', async () => {
    renderWithOtherDept(
      stateWithoutInitialCandidates(2, {
        'duplicate|name:営業部/p1': 'rejected',
        'duplicate|name:営業部/p2': 'rejected',
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    await screen.findByText('再検証の候補2');
    const confirm = await screen.findByRole('button', { name: '戦略書を確定する' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
  });

  it('再検証の候補を採用すると、部門間調整の候補として保存される', async () => {
    renderWithOtherDept(stateWithoutInitialCandidates(1));
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    const adopt = await screen.findByRole('button', { name: '採用する' });
    await waitFor(() => expect((adopt as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(adopt);
    await waitFor(() => expect(putBodies()).toHaveLength(1));
    const saved = putBodies()[0].state as unknown as { analysis: { candidates: unknown[] }; candidateDecisions: Record<string, string> };
    expect(saved.analysis.candidates).toHaveLength(1);
    expect(Object.values(saved.candidateDecisions)).toEqual(['adopted']);
  });
});

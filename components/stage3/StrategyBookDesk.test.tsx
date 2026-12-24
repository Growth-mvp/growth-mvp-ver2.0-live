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
// 調整対象の部門数は計画の内容で決まる。テストでは、部門間調整の対象数だけを差し替える
let mockScopeCount: number | null = null;
jest.doMock('@/lib/cascade/stage3Scope', () => {
  const actual = jest.requireActual('@/lib/cascade/stage3Scope');
  return {
    ...actual,
    adjustmentDepartmentCountOf: (departments: unknown[], state: WorkspaceState) =>
      mockScopeCount ?? actual.adjustmentDepartmentCountOf(departments, state),
  };
});
beforeEach(() => {
  mockScopeCount = 2;
});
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
  it('2部門以上で部門間調整が未分析なら、開始画面のAI作成ボタンを出し、確定ボタンは出さない', async () => {
    renderWithOtherDept(stateWithAnalysis({ withProposal: false, analysis: false }));
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    expect(await screen.findByRole('button', { name: 'AIで部門間調整案を作成' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '戦略書を確定する' })).toBeNull();
  });

  it('分析済みで調整候補が0件かつ再検証が有効なら、確定画面へ進み確定ボタンを押せる', async () => {
    const state = stateWithAnalysis({ withProposal: false, analysis: true });
    (state.analysis as unknown as { candidates: unknown[] }).candidates = [];
    (state as unknown as { verification: unknown }).verification = {
      basisKey: planBasisKey(state),
      createdAt: '2026-01-04T00:00:00.000Z',
      changeCount: 0,
      rejectedCount: 0,
      candidates: [],
    };
    renderWithOtherDept(state);
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    expect(await screen.findByText('戦略書を確定できます')).toBeTruthy();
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
    fireEvent.click(await screen.findByRole('button', { name: '戦略書を再生成してSTEP3へ進む' }));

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
    fireEvent.click(await screen.findByRole('button', { name: '戦略書を再生成してSTEP3へ進む' }));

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

function autoPilotConfirmedState(): WorkspaceState {
  const autoPilotDraft = (version: number, kind: 'initial' | 'regenerated') => ({
    draftId: `draft-ap${version}`,
    kind,
    version,
    source: 'autopilot',
    autoPilotHandoffId: 'handoff-1',
    createdAt: `2026-01-0${version}T00:00:00.000Z`,
    departments: [{ ...DEPT }],
    newProjects: [
      {
        candidateId: 'np-1',
        departmentKey: DEPT_KEY,
        project: { title: '新規A', reason: '理由', hypothesis: '仮説', description: '内容' },
      },
    ],
    generatedDepartmentKeys: [DEPT_KEY],
  });
  return {
    ...emptyWorkspaceState(),
    status: 'confirmed',
    confirmed: { confirmedAt: '2026-01-03T00:00:00.000Z', appliedCount: 1 },
    confirmedDepartmentKeys: [DEPT_KEY],
    drafts: [autoPilotDraft(1, 'initial'), autoPilotDraft(2, 'regenerated')],
    projectSelections: [
      { departmentKey: DEPT_KEY, departmentName: '営業部', candidateId: 'np-1', title: '新規A', decision: 'applied' },
    ],
  } as unknown as WorkspaceState;
}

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
  it('確定済みは簡潔な完了表示を初期画面にし、STEP表示や確定内容の一覧を出さない', async () => {
    mockServer(confirmedState());
    renderDesk();
    expect(await screen.findByText('事業・部門戦略が確定しました')).toBeTruthy();
    expect(screen.getByText('次は、戦略を具体的な行動に変えていきましょう。')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'STAGE4 実行計画へ進む' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^STEP4：/ })).toBeNull();
    expect(screen.queryByText(/採用するプロジェクトが0件です/)).toBeNull();
  });

  it('戦略書・PDFを見るを押すと、確定済みの戦略書を開き、STEPを行き来しても確定状態は変えない', async () => {
    mockServer(confirmedState());
    renderDesk();
    fireEvent.click(await screen.findByRole('button', { name: '戦略書・PDFを見る' }));
    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP3：/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^STEP3：/ }));
    expect(await screen.findByText(/版 2・確定版/)).toBeTruthy();
    expect(putBodies()).toHaveLength(0);
  });

  it('AutoPilotで再生成した草案でも、確定記録・採用済み候補・正式プロジェクトの紐づきが揃えば、AutoPilot確定の表示を出す', async () => {
    mockServer(autoPilotConfirmedState());
    renderDesk([{ ...DEPT, projects: [{ id: 'p-np-1', sourceCandidateId: 'np-1', title: '新規A' }] } as unknown as Department]);
    fireEvent.click(await screen.findByRole('button', { name: '戦略書・PDFを見る' }));
    expect(await screen.findByText('AutoPilotで確定した部門戦略です。')).toBeTruthy();
  });

  it('別部門の保存後も採用したAutoPilot草案を確定版で表示する', async () => {
    const state = autoPilotConfirmedState();
    state.drafts = [{
      ...state.drafts[1], generatedDepartmentKeys: [], kind: 'regenerated',
    }];
    mockServer(state);
    renderDesk([{ ...DEPT, projects: [{ id: 'p-np-1', sourceCandidateId: 'np-1', title: '新規A' }] } as unknown as Department]);
    fireEvent.click(await screen.findByRole('button', { name: '戦略書・PDFを見る' }));
    expect(await screen.findByText('AutoPilotで確定した部門戦略です。')).toBeTruthy();
    expect(screen.getByText('版 2・確定版')).toBeTruthy();
  });

  it('正式プロジェクトへの紐づきが無いAutoPilot草案は、AutoPilot確定の表示を出さない', async () => {
    mockServer(autoPilotConfirmedState());
    renderDesk([DEPT]);
    fireEvent.click(await screen.findByRole('button', { name: '戦略書・PDFを見る' }));
    await screen.findByText('この部門の確定内容');
    expect(screen.queryByText('AutoPilotで確定した部門戦略です。')).toBeNull();
  });

  it('採否を変更する操作で採否画面を開き、既存の採否ボタンを使える', async () => {
    mockServer(confirmedState());
    renderDesk();
    fireEvent.click(await screen.findByRole('button', { name: '戦略書・PDFを見る' }));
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

  it('再検証で候補が見つかったら、追加の調整案として採否を選べ、未判断のあいだは最終確認へ進めない', async () => {
    renderWithOtherDept(stateWithoutInitialCandidates(2));
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    expect(await screen.findByText('追加の調整案')).toBeTruthy();
    expect(screen.getByText('再検証の候補1')).toBeTruthy();
    expect(screen.getByText('再検証の候補2')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '採用する' }).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('button', { name: '最終確認へ進む' })).toBeNull();
    expect(screen.queryByRole('button', { name: '戦略書を確定する' })).toBeNull();
  });

  it('再検証の候補をすべて判断したら、0件の初回でも確定画面から確定できる', async () => {
    renderWithOtherDept(
      stateWithoutInitialCandidates(2, {
        'duplicate|name:営業部/p1': 'rejected',
        'duplicate|name:営業部/p2': 'rejected',
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    expect(await screen.findByText('戦略書を確定できます')).toBeTruthy();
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

describe('採否ボタン押下後の保存表示（STEP4）', () => {
  async function openStep4() {
    renderDesk();
    await waitFor(() => expect((screen.getByRole('button', { name: /^STEP4：/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^STEP4：/ }));
    return (await screen.findByText('新規A')).closest('div.rounded-xl') as HTMLElement;
  }

  function holdSaves() {
    const answer = mockAuthFetchJson.getMockImplementation();
    const release: { finish: (value: unknown) => void } = { finish: () => undefined };
    mockAuthFetchJson.mockImplementation((url: string, init?: { method?: string }) =>
      init?.method === 'PUT'
        ? new Promise((resolve) => {
            release.finish = resolve;
          })
        : answer?.(url, init),
    );
    return release;
  }

  it('押した直後に保存中を出し、保存が終わるまで採用を確定表示にしない', async () => {
    mockServer(stateWithRegeneratedDraft());
    const release = holdSaves();
    const card = await openStep4();
    fireEvent.click(within(card).getByRole('button', { name: '採用する' }));
    expect(await within(card).findByText('保存中…')).toBeTruthy();
    expect(within(card).getByRole('button', { name: '採用する' }).getAttribute('aria-pressed')).toBe('false');
    release.finish({ ok: true, version: 6 });
    await waitFor(() => expect(within(card).queryByText('保存中…')).toBeNull());
    expect(within(card).getByRole('button', { name: '採用する' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('保存中は同じ採否ボタンを押せず、判断を二重に送らない', async () => {
    mockServer(stateWithRegeneratedDraft());
    const release = holdSaves();
    const card = await openStep4();
    fireEvent.click(within(card).getByRole('button', { name: '採用する' }));
    await within(card).findByText('保存中…');
    expect((within(card).getByRole('button', { name: '採用する' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(card).getByRole('button', { name: '採用する' }));
    release.finish({ ok: true, version: 6 });
    await waitFor(() => expect(within(card).queryByText('保存中…')).toBeNull());
    expect(putBodies()).toHaveLength(1);
  });

  it('保存できなければ、その行に理由を出し、保存済みの採否へ戻して再操作できる', async () => {
    mockServer(stateWithRegeneratedDraft());
    const answer = mockAuthFetchJson.getMockImplementation();
    mockAuthFetchJson.mockImplementation((url: string, init?: { method?: string }) =>
      init?.method === 'PUT' ? Promise.reject(new Error('network down')) : answer?.(url, init),
    );
    const card = await openStep4();
    fireEvent.click(within(card).getByRole('button', { name: '採用する' }));
    expect(await within(card).findByText('保存できませんでした。もう一度お試しください。')).toBeTruthy();
    expect(within(card).queryByText('保存中…')).toBeNull();
    const adopt = within(card).getByRole('button', { name: '採用する' }) as HTMLButtonElement;
    expect(adopt.getAttribute('aria-pressed')).toBe('false');
    expect(adopt.disabled).toBe(false);
  });
});

describe('調整対象が1事業・部門の場合', () => {
  it('他の部門の作業が残っていれば、部門間調整は不要と判定せず、残りの作業を案内する', async () => {
    mockScopeCount = 1;
    const state = stateWithRegeneratedDraft();
    (state as unknown as { scopeDepartmentKeys: string[] }).scopeDepartmentKeys = [DEPT_KEY, OTHER_KEY];
    renderWithOtherDept(state);
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    expect((await screen.findAllByText(/戦略書の作成が残っています/)).length).toBeGreaterThan(0);
    expect(screen.queryByText('戦略書を確定できます')).toBeNull();
    expect(screen.queryByRole('button', { name: '戦略書を確定する' })).toBeNull();
  });

  it('他の部門の作業が終わっていれば、部門間調整は不要と判定して確定できる', async () => {
    mockScopeCount = 1;
    const state = stateWithAnalysis({ withProposal: false, analysis: false });
    (state as unknown as { projectSelections: unknown[] }).projectSelections = state.projectSelections.map((p) => ({
      ...p,
      decision: 'discarded',
    }));
    renderWithOtherDept(state);
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    expect(await screen.findByText('戦略書を確定できます')).toBeTruthy();
    const confirm = await screen.findByRole('button', { name: '戦略書を確定する' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
  });
});

describe('追加の調整案がある間の表示', () => {
  it('判断済みの初回候補を折りたたみ、追加の調整案を見せて、最終確認へ進むボタンは出さない', async () => {
    const state = stateWithAnalysis({ withProposal: false, analysis: true });
    (state as unknown as { candidateDecisions: Record<string, string> }).candidateDecisions = { 'adj-1': 'rejected' };
    (state as unknown as { verification: unknown }).verification = {
      basisKey: planBasisKey(state),
      createdAt: '2026-01-04T00:00:00.000Z',
      changeCount: 1,
      rejectedCount: 0,
      round: 1,
      candidates: [
        {
          id: 'vr-1',
          kind: 'duplicate',
          title: '追加の重複候補',
          summary: '採用後に重なりが生じています。',
          dialogueTopics: ['役割の分担'],
          departments: [
            { departmentKey: DEPT_KEY, name: '営業部' },
            { departmentKey: OTHER_KEY, name: '開発部' },
          ],
          planRefs: [{ departmentKey: DEPT_KEY, projectId: 'p2', departmentName: '営業部', projectTitle: '新規B' }],
        },
      ],
    };
    renderWithOtherDept(state);
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    expect(await screen.findByText('追加の調整案')).toBeTruthy();
    expect(screen.getByText('判断済み 1件')).toBeTruthy();
    expect(screen.getByText('追加の重複候補')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '最終確認へ進む' })).toBeNull();
  });
});

describe('段階的な確定（確定対象の事業・部門）', () => {
  it('一部の事業だけ確定した完了画面は、今回の対象の範囲を示す', async () => {
    const state = confirmedState();
    (state as unknown as { confirmed: unknown }).confirmed = {
      confirmedAt: '2026-11-25T00:00:00.000Z',
      appliedCount: 0,
      scopeDepartmentKeys: [DEPT_KEY],
    };
    renderWithOtherDept(state);
    expect(await screen.findByText('事業・部門戦略が確定しました')).toBeTruthy();
    expect(screen.getByText(/確定済みの事業・部門：営業部/)).toBeTruthy();
    expect(screen.queryByText(/正式データに反映済みです/)).toBeNull();
  });

  it('確定対象に入れる事業・部門を、部門間調整の画面で選べる', async () => {
    const state = stateWithAnalysis({ withProposal: false, analysis: false });
    renderWithOtherDept(state);
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    expect(await screen.findByText('今回の確定対象')).toBeTruthy();
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    expect((boxes[0] as HTMLInputElement).checked).toBe(true);
  });
});

describe('確定対象の保存（操作の遅れと保存の競合）', () => {
  it('チェックは押した時点で反映し、保存は順に1回ずつ行う（前の保存の版を使う）', async () => {
    const state = stateWithAnalysis({ withProposal: false, analysis: false });
    mockServer(state);
    const answer = mockAuthFetchJson.getMockImplementation();
    const release: { finish: (value: unknown) => void } = { finish: () => undefined };
    mockAuthFetchJson.mockImplementation((url: string, init?: { method?: string }) =>
      init?.method === 'PUT'
        ? new Promise((resolve) => {
            release.finish = resolve;
          })
        : answer?.(url, init),
    );
    renderDesk([DEPT, OTHER_DEPT]);
    fireEvent.click(await screen.findByRole('button', { name: /部門間調整/ }));
    const boxes = (await screen.findAllByRole('checkbox')) as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, true]);

    fireEvent.click(boxes[1]);
    expect(boxes[1].checked).toBe(false);
    fireEvent.click(boxes[1]);
    expect(boxes[1].checked).toBe(true);
    await waitFor(() => expect(putBodies()).toHaveLength(1));
    release.finish({ ok: true, version: 7 });
    await waitFor(() => expect(putBodies()).toHaveLength(2));
    const puts = mockAuthFetchJson.mock.calls
      .filter(([, init]) => (init as { method?: string } | undefined)?.method === 'PUT')
      .map(([, init]) => (init as { json: { expectedVersion: number; state: WorkspaceState } }).json);
    expect(puts[1].expectedVersion).toBe(7);
    expect(puts[1].state.scopeDepartmentKeys).toEqual([DEPT_KEY, OTHER_KEY]);
  });
});

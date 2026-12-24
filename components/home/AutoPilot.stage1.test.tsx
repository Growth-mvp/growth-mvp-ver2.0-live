/** @jest-environment jsdom */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Checkpoint } from '@/lib/autopilot/schema';

jest.mock('@/lib/autopilot/stage2WorkingDraft');
jest.mock('@/lib/autopilot/stage3WorkingDraft');
jest.mock('@/utils/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'user' }, access_token: 'fixture' } } }) } },
}));
jest.mock('@/store/userStore', () => {
  const state = { user: { id: 'user' }, companyId: 'company', role: 'admin', membershipVerified: true };
  return { useUserStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) };
});
jest.mock('@/store/strategyStore', () => {
  const state: Record<string, unknown> = {
    companyId: 'company', strategyId: 'strategy', companyName: 'ＮＧＫ株式会社',
    dirty: false, revision: 3, setProfile: jest.fn(), setFinancePL: jest.fn(), setFinanceBS: jest.fn(),
    setStage1Issues: jest.fn((issues) => { state.stage1Issues = issues; }), setCompanyTargets: jest.fn(),
    saveStrategyData: jest.fn().mockResolvedValue({ ok: true }),
  };
  return { useStrategyStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) };
});

const { runStage2WorkingDraft } = require('@/lib/autopilot/stage2WorkingDraft') as typeof import('@/lib/autopilot/stage2WorkingDraft');
const { runStage3WorkingDraft, verifyStage3Adoption } = require('@/lib/autopilot/stage3WorkingDraft') as typeof import('@/lib/autopilot/stage3WorkingDraft');
const { useStrategyStore } = require('@/store/strategyStore') as typeof import('@/store/strategyStore');
const AutoPilot = (require('./AutoPilot') as typeof import('./AutoPilot')).default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const StrategyHeading = (require('./StrategyHeading') as typeof import('./StrategyHeading')).default;

const result: Checkpoint = {
  snapshot: {
    companyName: 'ＮＧＫ株式会社', revision: 'e'.repeat(64), baseRevision: 3, asOfMonth: '2026-12',
    industry: '', business: '', customerSegment: '', segments: [], targets: [], actuals: [],
    departments: [{ id: 'company-wide', name: '全社', basis: 'proposed', mission: '', existingProjects: [] }],
    principles: { mission: '', vision: '', values: '', ceoIntent: '' },
    indicators: { operatingMarginPct: null, revenueCagrPct: null, roicPct: null },
    missing: [], registeredIssues: [],
    publicData: { companyName: 'ＮＧＫ株式会社', financials: null, notices: [], business: {
      text: 'セラミック製品の製造・販売', source: { kind: 'EDINET', docId: 'S100YF7M', periodEnd: '2026-03-31' },
    } },
    stage1Inputs: { fiscalYearEnd: '3', pl: [{ year: 2026, revenue: 670_125_000_000 }] },
  },
  plans: [],
};

function fillForm(site?: string) {
  fireEvent.click(screen.getByRole('button', { name: 'AutoPilotで一括作成' }));
  fireEvent.change(screen.getByLabelText('目標年度'), { target: { value: '2029' } });
  fireEvent.change(screen.getByLabelText('売上高（百万円）'), { target: { value: '720000' } });
  fireEvent.change(screen.getByLabelText('営業利益（百万円）'), { target: { value: '100000' } });
  if (site) fireEvent.change(screen.getByLabelText('公式サイトURL'), { target: { value: site } });
}
function start(site?: string) {
  fillForm(site);
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '一括作成を開始' }));
  fireEvent.click(screen.getByRole('button', { name: '理解して開始' }));
}
const featureFlag = process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED;
beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(useStrategyStore.getState(), {
    stage1Issues: [], refetchFromServer: jest.fn().mockResolvedValue(undefined), restoreReady: true,
  });
  process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = 'true';
  jest.mocked(runStage3WorkingDraft).mockResolvedValue(null);
  jest.mocked(verifyStage3Adoption).mockResolvedValue({ unconfirmed: [], unapplied: [] });
  globalThis.fetch = jest.fn().mockResolvedValue({
    ok: true, json: async () => ({ snapshot: { ...result.snapshot, stage1Blockers: [] } }),
  });
});
afterEach(() => {
  if (featureFlag === undefined) delete process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED;
  else process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = featureFlag;
});

test('一括作成ボタンで取得結果がSTAGE1の入力欄用storeへ渡り、既存の保存処理が呼ばれる', async () => {
  render(<AutoPilot />);
  start();
  const state = useStrategyStore.getState();
  await waitFor(() => expect(state.setCompanyTargets).toHaveBeenCalledWith(expect.arrayContaining([
    expect.objectContaining({ label: '売上高', unit: '百万円', dueYear: 2029, base: 720000 }),
    expect.objectContaining({ label: '営業利益', unit: '百万円', dueYear: 2029, base: 100000 }),
  ])));
  expect(state.saveStrategyData).toHaveBeenNthCalledWith(1, { reason: 'stage2:autopilot-goals', conflictRetry: false });
  await waitFor(() => expect(state.saveStrategyData).toHaveBeenCalledWith({ reason: 'stage1:autopilot-public-input', conflictRetry: false }));
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
  expect(await screen.findByText(/STAGE1の論点が通常画面に保存されていません/)).toBeTruthy();
  expect(runStage2WorkingDraft).not.toHaveBeenCalled();
  const request = jest.mocked(globalThis.fetch).mock.calls[1][1];
  expect(JSON.parse(String(request?.body))).toMatchObject({ step: 'stage1', checkOnly: true });
  expect(state.setProfile).toHaveBeenCalledWith({ businessContent: 'セラミック製品の製造・販売', fiscalYearEnd: '3' });
  expect(state.setFinancePL).toHaveBeenCalledWith([{ year: 2026, revenue: 670_125_000_000 }]);
  expect((await screen.findByRole('link', { name: 'STAGE1 企業価値分析' })).getAttribute('href')).toBe('/stage1');
});

test('既存の未保存編集がある状態では入力を変えず、先に全体保存を案内する', async () => {
  const state = useStrategyStore.getState();
  state.dirty = true;
  try {
    render(<AutoPilot />);
    start();
    expect(await screen.findByText(/「全体保存」で編集中の内容を保存/)).toBeTruthy();
    expect(state.setFinancePL).not.toHaveBeenCalled();
    expect(state.saveStrategyData).not.toHaveBeenCalled();
  } finally {
    state.dirty = false;
  }
});

test('取得した財務を保存してから論点を登録し、登録結果を再取得する', async () => {
  const issue = {
    title: 'エネルギー＆インダストリー事業の赤字の要因と改善余地を確認',
    description: '2026年決算の営業損失1,322百万円。製品別採算や費用を確認する。',
    scope: 'business' as const,
    segmentName: 'エネルギー＆インダストリー事業',
    linkedMetrics: ['operatingMargin'],
  };
  const afterInput = { ...result.snapshot,
    stage1Blockers: ['財務分析に基づく論点の登録'], suggestedFinancialIssue: issue,
  };
  const afterIssue = { ...result.snapshot, stage1Blockers: [], registeredIssues: [issue] };
  const candidateId = 'np-12345678';
  const draftId = 'draft-test';
  const refresh = jest.fn(async () => {
    Object.assign(useStrategyStore.getState(), {
      restoreReady: true,
      departments: [{ name: 'エネルギー事業', projects: [{ id: `p-${candidateId}` }] }],
    });
  });
  const chapters = [1, 2, 3, 4].map((n) => ({ title: `章${n}`, body: `第${n}章では、既存事業の実績と市場の変化を比較し、会社が資源を振り向ける事業を整理する。製品別の売上と採算を確認し、開発と販売が同じ重点用途に取り組めるよう、事業ごとの判断基準を定める。` }));
  const bridge = { keyThemes: ['テーマ'], departmentIssues: [], kpiCriteria: [] };
  Object.assign(useStrategyStore.getState() as unknown as Record<string, unknown>, {
    refetchFromServer: refresh,
    finalStoryDraft: chapters, finalStoryFinal: chapters, stage3_strategy_bridge: bridge,
    stage2FinalDocumentEdits: { confirmed: { confirmedAt: '2026-12-22T00:00:00.000Z', assumptions: { external: [], internal: [], implications: [] } } },
  });
  jest.mocked(runStage2WorkingDraft).mockResolvedValue({ bridge } as never);
  jest.mocked(runStage3WorkingDraft).mockResolvedValue({
    draftId, version: 1, kind: 'initial', createdAt: '', departments: [],
    newProjects: [{ departmentKey: 'energy', candidateId, project: { title: '製品別採算の改善' } }],
  });
  jest.mocked(globalThis.fetch)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: result.snapshot }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: afterInput }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: afterIssue }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ plan: {
      draftId, candidateId, candidateSignature: '{}', departmentName: 'エネルギー事業',
      projectTitle: '製品別採算の改善', bundle: {},
    } }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ count: 1, confirmedDepartments: 1 }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'FOUND', record: { version: 2, adopted: true, adoption: {}, startInfo: null } }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'OK', record: { startInfo: { at: '' } }, blockers: [] }) } as Response);
  render(<AutoPilot />);
  start();
  const state = useStrategyStore.getState();
  await waitFor(() => expect(runStage2WorkingDraft).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    registeredIssues: [issue], stage1Blockers: [],
  }), true));
  expect(state.setStage1Issues).toHaveBeenCalledTimes(1);
  expect(state.setStage1Issues).toHaveBeenCalledWith([issue]);
  expect(state.saveStrategyData).toHaveBeenNthCalledWith(2, { reason: 'stage1:autopilot-public-input', conflictRetry: false });
  expect(state.saveStrategyData).toHaveBeenNthCalledWith(3, { reason: 'stage1:autopilot-financial-issue', conflictRetry: false });
  expect(await screen.findByText(/新規作成 1件、実行の新規開始 1件、開始済みの既存計画 0件です/)).toBeTruthy();
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(globalThis.fetch).toHaveBeenCalledTimes(7);
  expect(jest.mocked(globalThis.fetch).mock.calls[3][0]).toBe('/api/autopilot/execution');
  expect(jest.mocked(globalThis.fetch).mock.calls[4][0]).toBe('/api/autopilot/adopt');
  expect(screen.getByRole('link', { name: 'STAGE4 実行計画' }).getAttribute('href')).toBe('/okr#autopilot-execution-plans');
});

test('実行開始済みの計画は開始APIを呼ばず、完了表示で新規開始と区別する', async () => {
  const issue = {
    title: 'エネルギー＆インダストリー事業の赤字の要因と改善余地を確認',
    description: '2026年決算の営業損失1,322百万円。製品別採算や費用を確認する。',
    scope: 'business' as const,
    segmentName: 'エネルギー＆インダストリー事業',
    linkedMetrics: ['operatingMargin'],
  };
  const afterInput = { ...result.snapshot, stage1Blockers: ['財務分析に基づく論点の登録'], suggestedFinancialIssue: issue };
  const afterIssue = { ...result.snapshot, stage1Blockers: [], registeredIssues: [issue] };
  const candidateId = 'np-12345678';
  const refresh = jest.fn(async () => {
    Object.assign(useStrategyStore.getState(), {
      restoreReady: true,
      departments: [{ name: 'エネルギー事業', projects: [{ id: `p-${candidateId}` }] }],
    });
  });
  const chapters = [1, 2, 3, 4].map((n) => ({ title: `章${n}`, body: `第${n}章では、既存事業の実績と市場の変化を比較し、会社が資源を振り向ける事業を整理する。製品別の売上と採算を確認し、開発と販売が同じ重点用途に取り組めるよう、事業ごとの判断基準を定める。` }));
  const bridge = { keyThemes: ['テーマ'], departmentIssues: [], kpiCriteria: [] };
  Object.assign(useStrategyStore.getState() as unknown as Record<string, unknown>, {
    refetchFromServer: refresh,
    finalStoryDraft: chapters, finalStoryFinal: chapters, stage3_strategy_bridge: bridge,
    stage2FinalDocumentEdits: { confirmed: { confirmedAt: '2026-12-22T00:00:00.000Z', assumptions: { external: [], internal: [], implications: [] } } },
  });
  jest.mocked(runStage2WorkingDraft).mockResolvedValue({ bridge } as never);
  jest.mocked(runStage3WorkingDraft).mockResolvedValue({
    draftId: 'draft-test', version: 1, kind: 'initial', createdAt: '', departments: [],
    newProjects: [{ departmentKey: 'energy', candidateId, project: { title: '製品別採算の改善' } }],
  });
  jest.mocked(globalThis.fetch)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: result.snapshot }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: afterInput }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: afterIssue }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ existingProjectId: `p-${candidateId}` }) } as Response)
    .mockResolvedValue({ ok: true, json: async () => ({ status: 'FOUND', record: { version: 2, adopted: true, adoption: {}, startInfo: { at: '2026-12-23T02:18:18.027Z' } } }) } as Response);
  render(<AutoPilot />);
  start();
  expect(await screen.findByText(/すでに開始済みの状態を確認しました。新規作成 0件、開始済みの既存計画 1件です。/)).toBeTruthy();
  expect(globalThis.fetch).toHaveBeenCalledTimes(6);
  expect(jest.mocked(globalThis.fetch).mock.calls.some(([path]) => path === '/api/stage4/plan-documents/transition' || path === '/api/autopilot/adopt')).toBe(false);
});

test('STAGE3の戦略書で確定が確認できなければ、STAGE4の実行を開始しない', async () => {
  const issue = {
    title: 'エネルギー＆インダストリー事業の赤字の要因と改善余地を確認',
    description: '2026年決算の営業損失1,322百万円。製品別採算や費用を確認する。',
    scope: 'business' as const,
    segmentName: 'エネルギー＆インダストリー事業',
    linkedMetrics: ['operatingMargin'],
  };
  const chapters = [1, 2, 3, 4].map((n) => ({ title: `章${n}`, body: `第${n}章では、既存事業の実績と市場の変化を比較し、会社が資源を振り向ける事業を整理する。製品別の売上と採算を確認し、開発と販売が同じ重点用途に取り組めるよう、事業ごとの判断基準を定める。` }));
  const bridge = { keyThemes: ['テーマ'], departmentIssues: [], kpiCriteria: [] };
  Object.assign(useStrategyStore.getState() as unknown as Record<string, unknown>, {
    finalStoryDraft: chapters, finalStoryFinal: chapters, stage3_strategy_bridge: bridge,
    stage2FinalDocumentEdits: { confirmed: { confirmedAt: '2026-12-22T00:00:00.000Z', assumptions: { external: [], internal: [], implications: [] } } },
  });
  jest.mocked(runStage2WorkingDraft).mockResolvedValue({ bridge } as never);
  jest.mocked(runStage3WorkingDraft).mockResolvedValue({
    draftId: 'draft-test', version: 1, kind: 'initial', createdAt: '', departments: [],
    newProjects: [{ departmentKey: 'energy', candidateId: 'np-12345678', project: { title: '製品別採算の改善' } }],
  });
  jest.mocked(verifyStage3Adoption).mockResolvedValue({ unconfirmed: ['エネルギー事業'], unapplied: [] });
  jest.mocked(globalThis.fetch)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: result.snapshot }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: { ...result.snapshot, stage1Blockers: ['財務分析に基づく論点の登録'], suggestedFinancialIssue: issue } }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: { ...result.snapshot, stage1Blockers: [], registeredIssues: [issue] } }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ plan: {
      draftId: 'draft-test', candidateId: 'np-12345678', candidateSignature: '{}', departmentName: 'エネルギー事業',
      projectTitle: '製品別採算の改善', bundle: {},
    } }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ count: 1, confirmedDepartments: 1 }) } as Response);
  render(<AutoPilot />);
  start();
  expect(await screen.findByText(/STAGE3の保存を戦略書で確認できませんでした。確定を確認できない事業・部門：エネルギー事業/)).toBeTruthy();
  expect(jest.mocked(globalThis.fetch).mock.calls.some(([path]) => String(path).startsWith('/api/stage4/'))).toBe(false);
});

test('公式サイトを指定でき、進行中に閉じて再表示しても処理は中断しない', async () => {
  const pending = new Promise(() => {});
  jest.mocked(fetch).mockReturnValueOnce(pending as Promise<Response>);
  render(<AutoPilot />);
  start('https://example.com/');
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  const init = jest.mocked(fetch).mock.calls[0][1];
  expect(JSON.parse(String(init?.body))).toMatchObject({ officialUrl: 'https://example.com/' });
  fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'AutoPilotで一括作成（実行中）' }));
  expect(screen.getByRole('status').textContent).toContain('会社情報');
  expect(init?.signal?.aborted).toBe(false);
});

test('会社の管理者（admin）以外には、AutoPilotの入口を表示しない', () => {
  const { useUserStore } = require('@/store/userStore') as typeof import('@/store/userStore');
  const user = useUserStore.getState() as unknown as { role: string };
  try {
    for (const role of ['manager', 'member']) {
      user.role = role;
      const { container, unmount } = render(<AutoPilot />);
      expect(container.innerHTML).toBe('');
      unmount();
    }
  } finally {
    user.role = 'admin';
  }
});

const CONFIRM_TEXT = /STAGE1〜6まで手動で完了した会社では実行しないでください。/;

test('入口を押しても入力画面を開くだけで、APIは呼ばない', () => {
  render(<AutoPilot />);
  fireEvent.click(screen.getByRole('button', { name: 'AutoPilotで一括作成' }));
  expect(screen.getByRole('dialog', { name: 'AutoPilotで一括作成' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '一括作成を開始' })).toBeTruthy();
  expect(screen.queryByText(CONFIRM_TEXT)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test('一括作成を開始では吹き出しで確認するだけで、戻るで閉じてAPIは呼ばない', () => {
  render(<AutoPilot />);
  fillForm();
  fireEvent.click(screen.getByRole('button', { name: '一括作成を開始' }));
  expect(screen.getByText(CONFIRM_TEXT)).toBeTruthy();
  expect(screen.getByRole('button', { name: '理解して開始' })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '戻る' }));
  expect(screen.queryByText(CONFIRM_TEXT)).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '一括作成を開始' }));
  expect(screen.getByRole('dialog', { name: 'AutoPilotで一括作成' })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

test('Escは吹き出しだけを閉じ、入力画面は残してAPIは呼ばない', () => {
  render(<AutoPilot />);
  fillForm();
  fireEvent.click(screen.getByRole('button', { name: '一括作成を開始' }));
  fireEvent.keyDown(screen.getByText(CONFIRM_TEXT), { key: 'Escape' });
  expect(screen.queryByText(CONFIRM_TEXT)).toBeNull();
  expect(screen.getByRole('dialog', { name: 'AutoPilotで一括作成' })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

test('ダイアログの閉じる要求（Esc）も、吹き出しが開いている間は吹き出しだけを閉じる', () => {
  render(<AutoPilot />);
  fillForm();
  fireEvent.click(screen.getByRole('button', { name: '一括作成を開始' }));
  const modal = screen.getByRole('dialog', { name: 'AutoPilotで一括作成' });
  fireEvent(modal, new Event('cancel', { cancelable: true }));
  expect(screen.queryByText(CONFIRM_TEXT)).toBeNull();
  expect(screen.getByRole('button', { name: '一括作成を開始' })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

test('理解して開始を押した時だけ、既存の実行処理（最初の段階のAPI）を呼ぶ', async () => {
  render(<AutoPilot />);
  fillForm();
  fireEvent.click(screen.getByRole('button', { name: '一括作成を開始' }));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '理解して開始' }));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(jest.mocked(fetch).mock.calls[0][0]).toBe('/api/autopilot');
});

test('必須項目が未入力でも、一括作成を開始では先に吹き出しを出し、APIは呼ばない', () => {
  render(<AutoPilot />);
  fireEvent.click(screen.getByRole('button', { name: 'AutoPilotで一括作成' }));
  fireEvent.click(screen.getByRole('button', { name: '一括作成を開始' }));
  expect(screen.getByText(CONFIRM_TEXT)).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

test('理解して開始を押した後に入力チェックし、不備があればエラーを表示して実行しない', () => {
  render(<AutoPilot />);
  fireEvent.click(screen.getByRole('button', { name: 'AutoPilotで一括作成' }));
  fireEvent.click(screen.getByRole('button', { name: '一括作成を開始' }));
  fireEvent.click(screen.getByRole('button', { name: '理解して開始' }));
  expect(screen.getByRole('alert').textContent).toContain('目標年度・売上高・営業利益を入力してください。');
  expect(screen.queryByText(CONFIRM_TEXT)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '一括作成を開始' })).toBeTruthy();
});

test('入力がそろっていれば、理解して開始で初めて実行処理を呼ぶ', async () => {
  render(<AutoPilot />);
  fillForm();
  fireEvent.click(screen.getByRole('button', { name: '一括作成を開始' }));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '理解して開始' }));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(jest.mocked(fetch).mock.calls[0][0]).toBe('/api/autopilot');
});

test('入口ボタンは「戦略をつくる」の見出しの右横に、同じ行で並ぶ', () => {
  render(<StrategyHeading />);
  const heading = screen.getByRole('heading', { name: '戦略をつくる' });
  const entry = screen.getByRole('button', { name: 'AutoPilotで一括作成' });
  expect(heading.parentElement).toBe(entry.parentElement);
  expect(heading.parentElement?.className).toContain('flex');
  expect(heading.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

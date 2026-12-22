/** @jest-environment jsdom */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Checkpoint } from '@/lib/autopilot/schema';

jest.mock('@/lib/autopilot/run', () => ({ runDraft: jest.fn() }));
jest.mock('@/utils/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'user' }, access_token: 'fixture' } } }) } },
}));
jest.mock('@/store/userStore', () => {
  const state = { user: { id: 'user' }, companyId: 'company', role: 'admin', membershipVerified: true };
  return { useUserStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) };
});
jest.mock('@/store/strategyStore', () => {
  const state = {
    companyId: 'company', strategyId: 'strategy', companyName: 'ＮＧＫ株式会社',
    dirty: false, revision: 3, setProfile: jest.fn(), setFinancePL: jest.fn(), setFinanceBS: jest.fn(),
    setStage1Issues: jest.fn(),
    saveStrategyData: jest.fn().mockResolvedValue({ ok: true }),
  };
  return { useStrategyStore: Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state }) };
});

const { runDraft } = require('@/lib/autopilot/run') as typeof import('@/lib/autopilot/run');
const { useStrategyStore } = require('@/store/strategyStore') as typeof import('@/store/strategyStore');
const AutoPilot = (require('./AutoPilot') as typeof import('./AutoPilot')).default;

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

const featureFlag = process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED;
beforeEach(() => {
  jest.clearAllMocks();
  sessionStorage.clear();
  process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED = 'true';
  jest.mocked(runDraft).mockImplementation(async ({ prepareStage1, checkpoint }) => {
    checkpoint(result);
    if (prepareStage1) await prepareStage1(result.snapshot);
    return result;
  });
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
  fireEvent.click(screen.getByRole('button', { name: 'AutoPilotで一括作成' }));
  const state = useStrategyStore.getState();
  await waitFor(() => expect(state.saveStrategyData).toHaveBeenCalledWith({ reason: 'stage1:autopilot-public-input' }));
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
  const request = jest.mocked(globalThis.fetch).mock.calls[0][1];
  expect(JSON.parse(String(request?.body))).toMatchObject({ step: 'stage1', checkOnly: true });
  expect(state.setProfile).toHaveBeenCalledWith({ businessContent: 'セラミック製品の製造・販売', fiscalYearEnd: '3' });
  expect(state.setFinancePL).toHaveBeenCalledWith([{ year: 2026, revenue: 670_125_000_000 }]);
  expect(screen.getByRole('link', { name: 'STAGE1の入力を確認する' }).getAttribute('href')).toBe('/stage1');
});

test('既存の未保存編集がある状態では入力だけを行い、まとめて保存できる旨を案内する', async () => {
  const state = useStrategyStore.getState();
  state.dirty = true;
  try {
    render(<AutoPilot />);
    fireEvent.click(screen.getByRole('button', { name: 'AutoPilotで一括作成' }));
    expect(await screen.findByText(/他の編集と一緒に「全体保存」/)).toBeTruthy();
    expect(state.setFinancePL).toHaveBeenCalled();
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
  const prepared = jest.fn();
  jest.mocked(runDraft).mockImplementation(async ({ prepareStage1, checkpoint }) => {
    const snapshot = await prepareStage1!(result.snapshot);
    prepared(snapshot);
    checkpoint({ snapshot, plans: [] });
    return { snapshot, plans: [] };
  });
  jest.mocked(globalThis.fetch)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: afterInput }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ snapshot: afterIssue }) } as Response);
  render(<AutoPilot />);
  fireEvent.click(screen.getByRole('button', { name: 'AutoPilotで一括作成' }));
  const state = useStrategyStore.getState();
  await waitFor(() => expect(prepared).toHaveBeenCalledWith(expect.objectContaining({
    registeredIssues: [issue], stage1Blockers: [],
  })));
  expect(state.setStage1Issues).toHaveBeenCalledTimes(1);
  expect(state.setStage1Issues).toHaveBeenCalledWith([issue]);
  expect(state.saveStrategyData).toHaveBeenNthCalledWith(1, { reason: 'stage1:autopilot-public-input' });
  expect(state.saveStrategyData).toHaveBeenNthCalledWith(2, { reason: 'stage1:autopilot-financial-issue', conflictRetry: false });
  expect(globalThis.fetch).toHaveBeenCalledTimes(2);
});

/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockGetSession = jest.fn();
const mockVoiceStop = jest.fn();
const mockLiveVoiceStop = jest.fn();
let mockPathname = '/stage1';

jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
}));

jest.mock('@/hooks/useVoiceConversation', () => ({
  useVoiceConversation: () => ({
    status: 'off', notice: null, replyMode: 'text',
    start: jest.fn(), stop: (...args: unknown[]) => mockVoiceStop(...args),
    resume: jest.fn(), setReplyMode: jest.fn(),
  }),
}));
jest.mock('@/hooks/useGptLiveConversation', () => ({
  useGptLiveConversation: () => ({
    status: 'off', notice: null, start: jest.fn(),
    stop: (...args: unknown[]) => mockLiveVoiceStop(...args),
  }),
}));

jest.mock('@/utils/supabase/client', () => {
  // 本番の接続情報が環境にあっても使わないよう、ダミーの接続先で上書きする（通信は getSession をモックして行わない）
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'test-publishable-key';
  const actual = jest.requireActual('@/utils/supabase/client');
  return {
    ...actual,
    supabase: {
      auth: {
        getSession: (...args: unknown[]) => mockGetSession(...args),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
      },
    },
    safeGetSession: async () => ({ error: null, data: { session: { user: { id: 'user-1' } } } }),
  };
});

jest.mock('@/utils/supabase/strategy', () => {
  const actual = jest.requireActual('@/utils/supabase/strategy');
  return {
    getFullStrategyDataByCompany: jest.fn(async () => ({ data: null, error: null })),
    saveStrategyData: jest.fn(async () => ({ ok: true })),
    buildStateFromDbRow: actual.buildStateFromDbRow,
    buildFinanceCsvUnitMeta: actual.buildFinanceCsvUnitMeta,
    countTotalProjects: () => 0,
    getFullStrategyDataByStrategyId: jest.fn(async () => {
      throw new Error('unexpected call: getFullStrategyDataByStrategyId');
    }),
    deleteStrategyData: jest.fn(async () => {
      throw new Error('unexpected call: deleteStrategyData');
    }),
  };
});

jest.mock('@/components/AbstractCoachAvatar', () => ({
  __esModule: true,
  default: () => null,
}));

// esbuild 変換は jest.mock を巻き上げないため、モック登録の後で読み込む
const { default: CEOChatPanel, stage2ContextOf } = require('./CEOChatPanel') as typeof import('./CEOChatPanel');
import { externalAnalysisFingerprintOf, issueAnalysisFingerprintOf } from '@/lib/stage2/issueAnalysis';
const { useUserStore } = require('@/store/userStore') as typeof import('@/store/userStore');
const { useStrategyStore } = require('@/store/strategyStore') as typeof import('@/store/strategyStore');
import { describeAskFailure } from '@/lib/ceoChat/askPolicy';
const { ceoChatOwnerKey, CEO_CHAT_END_EVENT, openCeoChatRequest, updateCeoChatMessages, useCeoChatStore } = require('@/store/ceoChatStore') as typeof import('@/store/ceoChatStore');
const { CEO_CHAT_GREETING } = require('@/lib/ceoChat/chatHistory') as typeof import('@/lib/ceoChat/chatHistory');
const { useSelectedProjectStore } = require('@/lib/stage5/selectedProjectStore') as typeof import('@/lib/stage5/selectedProjectStore');

const COMPANY_A = 'company-a';
const COMPANY_B = 'company-b';
const STRATEGY_A = 'strategy-a';
const STRATEGY_B = 'strategy-b';
const GENERIC_ERROR = '通信エラー。ネットワーク/ログイン/権限をご確認ください。';

const mockFetch = jest.fn();

Element.prototype.scrollIntoView = jest.fn();

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function okResponse(content: string) {
  return { ok: true, status: 200, text: async () => JSON.stringify({ content }) };
}

function errorResponse(status: number, body: unknown = { error: 'error' }) {
  return { ok: false, status, text: async () => JSON.stringify(body) };
}

// パネルの初期表示（挨拶）は会話履歴として送信内容に含まれる（既存仕様）
const GREETING_HISTORY = { role: 'assistant', content: 'こんにちは！\n\nここでの相談は、あなたの許可なく社内に共有されません。\n\n周りには聞けないこと、言いにくいことも、気軽に話してください。' };

function chatBubbles(): string {
  return document.querySelector('[aria-live="polite"]')?.textContent ?? '';
}

function sentBody(callIndex = 0) {
  return JSON.parse(mockFetch.mock.calls[callIndex][1].body);
}

function setReady(companyId: string, strategyId: string) {
  act(() => {
    useStrategyStore.setState({
      companyId,
      pendingCompanyId: undefined,
      strategyId,
      restoreReady: true,
      __isFetchingFromServer: false,
      boot: { isHydrating: false, isHydrated: true },
    } as any);
  });
}

// 画面の企業だけが切り替わり、ストアはまだ古いまま（切替途中）
function switchUserCompanyOnly(companyId: string | null) {
  act(() => {
    useUserStore.setState({ companyId } as any);
  });
}

// 企業切替（layoutClient が行う userStore 更新と strategyStore のスコープ変更）
function switchCompany(companyId: string) {
  act(() => {
    useUserStore.setState({ companyId } as any);
    useStrategyStore.getState().setCompanyScope(companyId);
  });
}

// 切替の確定（refetch 完了により strategyStore が新企業の値を持つ状態）
function completeSwitchTo(companyId: string, strategyId: string) {
  act(() => {
    useStrategyStore.getState().setCompanyScope(companyId);
  });
  setReady(companyId, strategyId);
}

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function renderReadyPanel() {
  const view = render(<CEOChatPanel />);
  await waitFor(() => expect(textbox().disabled).toBe(false));
  return view;
}

function textbox() {
  return screen.getByRole('textbox') as HTMLTextAreaElement;
}

function sendButton() {
  return screen.getByRole('button', { name: '送信' }) as HTMLButtonElement;
}

async function sendText(text: string) {
  fireEvent.change(textbox(), { target: { value: text } });
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  mockPathname = '/stage1';
  jest.clearAllMocks();
  mockFetch.mockReset();
  mockVoiceStop.mockReset();
  mockLiveVoiceStop.mockReset();
  global.fetch = mockFetch as unknown as typeof fetch;
  mockGetSession.mockResolvedValue({ data: { session: { access_token: 'token-1' } } });
  useUserStore.setState({ user: null, companyId: null } as any);
  useUserStore.setState({ user: { id: 'user-1' } as any, companyId: COMPANY_A } as any);
  setReady(COMPANY_A, STRATEGY_A);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('同じ施策の会議メモに3回追記し、議事録の作成を依頼できる。会議の発言を通常の相談に送らない', async () => {
  const prior = process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS;
  process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS = 'true';
  mockPathname = '/execution';
  const target = { companyId: COMPANY_A, strategyId: STRATEGY_A, departmentId: 'd1', projectId: 'p1' };
  const note = jest.fn(() => true);
  const generate = jest.fn(async () => true);
  const meeting = useSelectedProjectStore.getState();
  meeting.setSelection({ ...target, projectTitle: '営業改善', departmentName: '営業部' });
  meeting.setMeetingCapture({ target, note, generate });
  try {
    await renderReadyPanel();
    const notes = ['試験完了', 'A案で進めることを決定', '営業部が月末までに確認'];
    for (const [index, entry] of notes.entries()) {
      await sendText(`・${entry}`);
      await waitFor(() => {
        expect(note).toHaveBeenNthCalledWith(index + 1, entry);
        expect(textbox().value).toBe('');
      });
    }
    await sendText('今日の議事録を作って');
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    expect(mockFetch).not.toHaveBeenCalled();
    for (const entry of notes) expect(chatBubbles()).not.toContain(entry);
  } finally {
    act(() => {
      meeting.setMeetingCapture(null);
      meeting.setSelection(null);
    });
    if (prior === undefined) delete process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS;
    else process.env.NEXT_PUBLIC_STAGE5_PROJECT_MEETINGS = prior;
  }
});

describe('会話開始前の質問例', () => {
  const STARTER = '今、何から取り組めばいい？';

  it('会話開始前は質問例を表示し、押すと既存の送信処理に渡して、以後は表示しない', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('回答'));
    await renderReadyPanel();

    const starter = screen.getByRole('button', { name: STARTER });
    fireEvent.click(starter);

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    expect(sentBody().messages.at(-1).content).toBe(STARTER);
    await waitFor(() => expect(screen.queryByRole('button', { name: STARTER })).toBeNull());
  });
});

describe('企業切替と送信ゲート', () => {
  it('企業切替中（画面は B、ストアは A）に送信しても API を呼ばず、案内と入力の保持を行う', async () => {
    await renderReadyPanel();
    switchUserCompanyOnly(COMPANY_B);

    await sendText('質問');

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('企業を切り替えています')
    );
    expect(mockFetch).not.toHaveBeenCalled();
    expect(textbox().value).toBe('質問');
  });

  it('企業情報が無い（画面の企業が null）場合も送信せず、入力を保持する', async () => {
    await renderReadyPanel();
    switchUserCompanyOnly(null);

    await sendText('質問');

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('企業情報を確認できません')
    );
    expect(mockFetch).not.toHaveBeenCalled();
    expect(textbox().value).toBe('質問');
  });

  it('getSession 待機中に企業が切り替わり、ストアがまだ古い間は、旧 strategyId で送信しない', async () => {
    const session = deferred<unknown>();
    mockGetSession.mockReturnValueOnce(session.promise);
    await renderReadyPanel();

    await sendText('質問');
    await waitFor(() => expect(mockGetSession).toHaveBeenCalled());

    switchUserCompanyOnly(COMPANY_B);
    act(() => {
      useStrategyStore.getState().setCompanyScope(COMPANY_B);
    });

    await act(async () => {
      session.resolve({ data: { session: { access_token: 'token-1' } } });
    });
    await flush();

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it(
    'getSession 待機中に企業切替が完了しても、切替前の企業のリクエストを送らない',
    async () => {
      const session = deferred<unknown>();
      mockGetSession.mockReturnValueOnce(session.promise);
      mockFetch.mockResolvedValue(okResponse('回答'));
      await renderReadyPanel();

      await sendText('質問');
      await waitFor(() => expect(mockGetSession).toHaveBeenCalled());

      switchCompany(COMPANY_B);
      setReady(COMPANY_B, STRATEGY_B);

      await act(async () => {
        session.resolve({ data: { session: { access_token: 'token-1' } } });
      });
      await flush();

      expect(mockFetch).not.toHaveBeenCalled();
    }
  );

  it('A社への送信後にB社へ切り替え、遅れて届いた A社の応答は表示しない', async () => {
    const pending = deferred<Response>();
    let signal: AbortSignal | undefined;
    mockFetch.mockImplementationOnce((_input, init) => {
      signal = init?.signal as AbortSignal | undefined;
      return pending.promise;
    });
    await renderReadyPanel();

    await sendText('A社への質問');
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));

    switchCompany(COMPANY_B);
    setReady(COMPANY_B, STRATEGY_B);
    expect(signal?.aborted).toBe(true);

    await act(async () => {
      pending.resolve(okResponse('A社の回答') as Response);
    });
    await flush();

    expect(chatBubbles()).not.toContain('A社の回答');
    expect(chatBubbles()).not.toContain('A社への質問');
    expect(chatBubbles()).toContain('何でも相談してください。');
  });

  it('A社からB社へ切り替えると A社の会話履歴を破棄し、B社の送信には A社の履歴を含めない', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('A社の回答'));
    await renderReadyPanel();

    await sendText('A社への質問');
    await waitFor(() => expect(screen.getByText('A社の回答')).toBeTruthy());

    switchCompany(COMPANY_B);
    setReady(COMPANY_B, STRATEGY_B);
    await flush();

    expect(chatBubbles()).not.toContain('A社の回答');
    expect(chatBubbles()).not.toContain('A社への質問');

    mockFetch.mockResolvedValueOnce(okResponse('B社の回答'));
    await sendText('B社への質問');
    await waitFor(() => expect(screen.getByText('B社の回答')).toBeTruthy());

    expect(sentBody(1).companyId).toBe(COMPANY_B);
    expect(sentBody(1).strategyId).toBe(STRATEGY_B);
    expect(sentBody(1).messages).toEqual([GREETING_HISTORY, { role: 'user', content: 'B社への質問' }]);
  });

  it('パネルを閉じると送信を中断し、再マウント後に会話を復元しない', async () => {
    const pending = deferred<unknown>();
    let signal: AbortSignal | undefined;
    mockFetch.mockImplementationOnce((_input, init) => {
      signal = init?.signal as AbortSignal | undefined;
      return pending.promise;
    });
    const first = await renderReadyPanel();

    await sendText('質問');
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));

    first.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      pending.resolve(okResponse('保持される回答'));
    });

    await renderReadyPanel();
    await flush();

    expect(screen.queryByText('質問')).toBeNull();
    expect(screen.queryByText('保持される回答')).toBeNull();
    expect(useCeoChatStore.getState().messages).toEqual(CEO_CHAT_GREETING);
  });
});

describe('STAGE2経営課題の相談文脈', () => {
  it('経営者が編集した課題だけを相談文脈に渡し、事業範囲が変わったら出典に古い印を付ける', () => {
    const issueBlocks = [{ id: 'i1', title: 'STAGE1の論点', summary: '主力顧客の更新鈍化' }];
    const externalScope = { companyId: COMPANY_A, companyName: '架空製造', industry: '精密機器', location: '関東', customerSegment: '産業機器メーカー', businessContent: '制御装置設計', businessSegments: [{ name: '制御' }], businessPortfolio: [] };
    const externalFingerprint = externalAnalysisFingerprintOf(externalScope);
    const swotSuggestions = {
      generatedAt: '2026-01-01T00:00:00.000Z', opportunity: ['市場機会'], threat: [], sources: [{ title: '最新市場調査', url: 'https://example.test' }], evidence: { findings: [] },
      insights: { opportunity: [], threat: [] }, candidatePool: { candidates: [] }, selection: { entries: {} }, analysisScopeFingerprint: externalFingerprint,
      issueAnalysis: { issues: [{ id: 'stable-1', title: 'AI案', content: 'AI本文', importance: '高い', impact: '収益向上', evidence: '調査根拠', crossSwot: 'SO', unknowns: '需要規模は仮説', priority: 1 }], inputFingerprint: '' },
      issueEdits: { 'stable-1': { title: '経営者の課題名', content: '経営者が修正した本文' } },
    };
    const base: any = {
      companyId: COMPANY_A, strategyId: STRATEGY_A, companyName: '架空製造', industry: '精密機器', location: '関東', customerSegment: '産業機器メーカー', businessContent: '制御装置設計', businessSegments: [{ name: '制御' }], businessPortfolio: [],
      stage1Issues: issueBlocks, valueAnalysis: undefined, companyTargets: [], financePL: [], ceoIntent: '地域の供給を支える', thought: '', mission: '安全な設備', vision: '', value: '', strength: '保守力', weakness: '', opportunity: '', threat: '', swotSuggestions,
    };
    const otAnalysis = { generatedAt: swotSuggestions.generatedAt, opportunity: swotSuggestions.opportunity, threat: swotSuggestions.threat, insights: swotSuggestions.insights, sources: swotSuggestions.sources, evidence: swotSuggestions.evidence, candidatePool: swotSuggestions.candidatePool, selection: swotSuggestions.selection, analysisScopeFingerprint: externalFingerprint };
    swotSuggestions.issueAnalysis.inputFingerprint = issueAnalysisFingerprintOf({ strategyDataId: STRATEGY_A, companyId: COMPANY_A, externalScopeFingerprint: externalFingerprint, ceoIntent: base.ceoIntent, mvv: { thought: '', mission: '安全な設備', vision: '', value: '' }, targets: [], finance: [], issueBlocks, business: { industry: '精密機器', businessContent: '制御装置設計', businessSegments: base.businessSegments }, portfolio: [], swot: { strength: '保守力', weakness: '', opportunity: '', threat: '' }, otAnalysis });

    const current = stage2ContextOf(base, null);
    expect(current.managementIssues).toEqual([expect.objectContaining({ id: 'stable-1', edits: { title: '経営者の課題名', content: '経営者が修正した本文' } })]);
    expect(JSON.stringify(current)).not.toContain('AI本文');
    expect(current.externalAnalysisStale).toBe(false);
    expect(current.issueAnalysisSources).toHaveLength(1);

    const changed = stage2ContextOf({ ...base, industry: '医療機器' }, null);
    expect(changed.managementIssues[0].edits.title).toBe('経営者の課題名');
    expect(changed.externalAnalysisStale).toBe(true);
    expect(changed.issueAnalysisSources).toEqual([]);
  });
});

describe('企業切替時の下書きと遅延応答', () => {
  it('A社の未送信の下書きは、切替時にクリアされ、B社の入力欄へ引き継がれない', async () => {
    await renderReadyPanel();
    fireEvent.change(textbox(), { target: { value: 'A社の下書き' } });

    switchCompany(COMPANY_B);
    setReady(COMPANY_B, STRATEGY_B);
    await flush();

    expect(textbox().value).toBe('');
  });

  it('切替確定前に送信が拒否された下書きは、保持される', async () => {
    await renderReadyPanel();
    switchUserCompanyOnly(COMPANY_B);

    await sendText('B社の下書き');
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('企業を切り替えています')
    );

    expect(textbox().value).toBe('B社の下書き');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('切替中に入力した文章は、切替確定後も入力欄に保持される', async () => {
    await renderReadyPanel();
    switchUserCompanyOnly(COMPANY_B);
    fireEvent.change(textbox(), { target: { value: '切替中に入力したB社の文章' } });

    completeSwitchTo(COMPANY_B, STRATEGY_B);
    await flush();

    expect(textbox().value).toBe('切替中に入力したB社の文章');
  });

  it('切替中に送信が拒否された通知は、切替確定後の画面に残らない', async () => {
    await renderReadyPanel();
    switchUserCompanyOnly(COMPANY_B);
    await sendText('B社の下書き');
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeNull());

    completeSwitchTo(COMPANY_B, STRATEGY_B);
    await flush();

    expect(screen.queryByRole('status')).toBeNull();
    expect(textbox().value).toBe('B社の下書き');
  });

  it('A社の遅延応答によって、B社の入力欄と会話履歴は変更されない', async () => {
    const pending = deferred<unknown>();
    mockFetch.mockReturnValueOnce(pending.promise);
    await renderReadyPanel();

    await sendText('A社への質問');
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));

    switchCompany(COMPANY_B);
    setReady(COMPANY_B, STRATEGY_B);
    fireEvent.change(textbox(), { target: { value: 'B社の下書き' } });

    await act(async () => {
      pending.resolve(okResponse('A社の回答'));
    });
    await flush();

    expect(textbox().value).toBe('B社の下書き');
    expect(chatBubbles()).not.toContain('A社の回答');
    expect(chatBubbles()).not.toContain('A社への質問');
  });

  it('同一企業内の再描画や状態の更新では、入力中の下書きを消さない', async () => {
    await renderReadyPanel();
    fireEvent.change(textbox(), { target: { value: '保持される下書き' } });

    act(() => {
      useUserStore.setState({ companyId: COMPANY_A } as any);
    });
    setReady(COMPANY_A, STRATEGY_A);
    await flush();

    expect(textbox().value).toBe('保持される下書き');
  });

  it('企業切替後、B社として正常に質問でき、B社の情報で送信される', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('B社の回答'));
    await renderReadyPanel();

    switchCompany(COMPANY_B);
    setReady(COMPANY_B, STRATEGY_B);
    await sendText('B社への質問');
    await waitFor(() => expect(screen.getByText('B社の回答')).toBeTruthy());

    expect(sentBody().companyId).toBe(COMPANY_B);
    expect(sentBody().strategyId).toBe(STRATEGY_B);
    expect(sentBody().messages).toEqual([GREETING_HISTORY, { role: 'user', content: 'B社への質問' }]);
  });
});

describe('画面情報の送信', () => {
  it('登録済みの画面からの送信は、screenId だけを送る（pathname は送らない）', async () => {
    mockPathname = '/stage1';
    mockFetch.mockResolvedValueOnce(okResponse('回答'));
    await renderReadyPanel();

    await sendText('質問');
    await waitFor(() => expect(screen.getByText('回答')).toBeTruthy());

    expect(sentBody().screen).toEqual({ screenId: 'stage1' });
    expect(JSON.stringify(sentBody())).not.toContain('/stage1');
  });

  it('未登録の pathname からの送信は、画面情報を含めない', async () => {
    mockPathname = '/no-such-page';
    mockFetch.mockResolvedValueOnce(okResponse('回答'));
    await renderReadyPanel();

    await sendText('質問');
    await waitFor(() => expect(screen.getByText('回答')).toBeTruthy());

    expect(sentBody().screen).toBeUndefined();
    expect(JSON.stringify(sentBody())).not.toContain('/no-such-page');
  });
});

describe('同一企業での送信', () => {
  it('companyId と strategyId が同じ企業に属するとき、正しい値で送信し、応答を表示する', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('回答です'));
    await renderReadyPanel();

    await sendText('質問');
    await waitFor(() => expect(screen.getByText('回答です')).toBeTruthy());

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(sentBody()).toEqual({
      userId: 'user-1',
      strategyId: STRATEGY_A,
      companyId: COMPANY_A,
      screen: { screenId: 'stage1' },
      messages: [GREETING_HISTORY, { role: 'user', content: '質問' }],
    });
    expect(textbox().value).toBe('');
  });
});

describe('エラー表示', () => {
  it.each([
    ['401', 401],
    ['403', 403],
    ['429', 429],
    ['500', 500],
  ])('HTTP %s の応答は、その種別に応じた案内を表示する', async (_label, status) => {
    mockFetch.mockResolvedValueOnce(errorResponse(status));
    await renderReadyPanel();

    await sendText('質問');

    const expected = describeAskFailure({ kind: 'http', status });
    await waitFor(() => expect(screen.getByText(expected)).toBeTruthy());
    expect(screen.queryByText(GENERIC_ERROR)).toBeNull();
  });

  it('ネットワーク断は、通信の案内を表示する', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await renderReadyPanel();

    await sendText('質問');

    const expected = describeAskFailure({ kind: 'network' });
    await waitFor(() => expect(screen.getByText(expected)).toBeTruthy());
    expect(screen.queryByText(GENERIC_ERROR)).toBeNull();
  });

  it('送信に失敗した質問は履歴に残り、入力欄は空になる（現状の仕様）', async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(500));
    await renderReadyPanel();

    await sendText('失敗した質問');
    await waitFor(() =>
      expect(screen.getByText(describeAskFailure({ kind: 'http', status: 500 }))).toBeTruthy()
    );
    expect(screen.getByText('失敗した質問')).toBeTruthy();
    expect(textbox().value).toBe('');
  });
});

describe('会話履歴の保持', () => {
  it('パネルを閉じて開き直すと、同一企業でも会話を復元しない', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('回答です'));
    const first = await renderReadyPanel();
    await sendText('質問');
    await waitFor(() => expect(screen.getByText('回答です')).toBeTruthy());

    first.unmount();
    await renderReadyPanel();

    expect(screen.queryByText('質問')).toBeNull();
    expect(screen.queryByText('回答です')).toBeNull();
    expect(useCeoChatStore.getState().messages).toEqual(CEO_CHAT_GREETING);
  });

  it('ログアウト後に同じユーザーで再ログインしても、前の会話は残らない', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('回答です'));
    await renderReadyPanel();
    await sendText('質問');
    await waitFor(() => expect(screen.getByText('回答です')).toBeTruthy());

    act(() => {
      useUserStore.setState({ user: null, companyId: null } as any);
    });
    act(() => {
      useUserStore.setState({ user: { id: 'user-1' } as any, companyId: COMPANY_A } as any);
    });
    setReady(COMPANY_A, STRATEGY_A);
    await flush();

    expect(screen.queryByText('回答です')).toBeNull();
    expect(chatBubbles()).toContain('何でも相談してください。');
  });

  it('企業を A→B→A と切り替えても、A の会話は復元されない', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('A社の回答'));
    await renderReadyPanel();
    await sendText('A社への質問');
    await waitFor(() => expect(screen.getByText('A社の回答')).toBeTruthy());

    switchCompany(COMPANY_B);
    setReady(COMPANY_B, STRATEGY_B);
    await flush();
    switchCompany(COMPANY_A);
    setReady(COMPANY_A, STRATEGY_A);
    await flush();

    expect(chatBubbles()).not.toContain('A社の回答');
    expect(chatBubbles()).not.toContain('A社への質問');
  });

  it('クリアで保持履歴が消え、次の送信には挨拶のみが履歴として含まれる', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('回答です'));
    await renderReadyPanel();
    await sendText('最初の質問');
    await waitFor(() => expect(screen.getByText('回答です')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'クリア' }));
    expect(screen.queryByText('回答です')).toBeNull();

    mockFetch.mockResolvedValueOnce(okResponse('次の回答'));
    await sendText('次の質問');
    await waitFor(() => expect(screen.getByText('次の回答')).toBeTruthy());

    expect(sentBody(1).messages).toEqual([GREETING_HISTORY, { role: 'user', content: '次の質問' }]);
  });

  it('AIへの送信履歴は件数と文字数の上限内に収まる', async () => {
    const ticket = openCeoChatRequest(ceoChatOwnerKey('user-1', COMPANY_A));
    for (let i = 0; i < 30; i++) {
      const role = i % 2 === 0 ? 'user' : 'assistant';
      updateCeoChatMessages(ticket, (msgs: any[]) => [...msgs, { role, content: `発言${i}` }]);
    }
    mockFetch.mockResolvedValueOnce(okResponse('回答'));
    await renderReadyPanel();
    await sendText('最新の質問');
    await waitFor(() => expect(screen.getByText('回答')).toBeTruthy());

    const sent = sentBody().messages;
    expect(sent.length).toBeLessThanOrEqual(10);
    expect(sent[sent.length - 1]).toEqual({ role: 'user', content: '最新の質問' });
  });

  it('会話本文を browser storage に保存しない', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('識別子 CHAT-PRIVATE-91f6'));
    await renderReadyPanel();
    await sendText('識別子 CHAT-PRIVATE-91f6');
    await waitFor(() => expect(screen.getAllByText('識別子 CHAT-PRIVATE-91f6')).toHaveLength(2));

    const local = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i) ?? '') ?? '').join('\n');
    const session = JSON.stringify(Object.entries(sessionStorage));
    expect(local).not.toContain('CHAT-PRIVATE-91f6');
    expect(session).not.toContain('CHAT-PRIVATE-91f6');
  });

  it('クリア時に送信を中断し、遅れて届いた回答を表示しない', async () => {
    const pending = deferred<Response>();
    let signal: AbortSignal | undefined;
    mockFetch.mockImplementationOnce((_input, init) => {
      signal = init?.signal as AbortSignal | undefined;
      return pending.promise;
    });
    await renderReadyPanel();
    await sendText('識別子 LATE-CHAT-6bd3');
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'クリア' }));

    expect(signal?.aborted).toBe(true);
    pending.resolve(okResponse('遅れて届いた回答 LATE-CHAT-6bd3') as Response);
    await flush();
    expect(screen.queryByText(/遅れて届いた回答/)).toBeNull();
    expect(useCeoChatStore.getState().messages.map((m) => m.content)).toEqual(CEO_CHAT_GREETING.map((m) => m.content));
  });

  it('失敗時も質問とエラー本文をブラウザーのconsoleへ出さない', async () => {
    const privateText = 'CONSOLE-PRIVATE-0c93';
    mockFetch.mockResolvedValueOnce(errorResponse(500, { content: privateText, error: privateText }));
    const errorSpy = console.error as jest.Mock;
    errorSpy.mockClear();
    await renderReadyPanel();
    await sendText(privateText);
    await waitFor(() => expect(chatBubbles()).toContain('一時的なエラー'));

    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(privateText);
  });

  it('初回マウントでは履歴を維持し、アプリ内pathname変更では送信を中断して履歴を消す', async () => {
    const pending = deferred<Response>();
    let signal: AbortSignal | undefined;
    mockFetch.mockImplementationOnce((_input, init) => {
      signal = init?.signal as AbortSignal | undefined;
      return pending.promise;
    });
    const ticket = openCeoChatRequest(ceoChatOwnerKey('user-1', COMPANY_A));
    updateCeoChatMessages(ticket, (messages: any[]) => [...messages, { role: 'user', content: '初回マウント前の会話' }]);
    const panel = await renderReadyPanel();
    expect(useCeoChatStore.getState().messages.some((message: any) => message.content === '初回マウント前の会話')).toBe(true);

    await sendText('遷移前の送信');
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    act(() => {
      mockPathname = '/stage2';
      panel.rerender(<CEOChatPanel />);
    });

    expect(signal?.aborted).toBe(true);
    expect(useCeoChatStore.getState().messages).toEqual(CEO_CHAT_GREETING);
    pending.resolve(okResponse('遅延した遷移前の回答') as Response);
    await flush();
    expect(useCeoChatStore.getState().messages).toEqual(CEO_CHAT_GREETING);
  });

  it('戻る・進むとチャット終了で会話をクリアする', async () => {
    mockFetch.mockResolvedValue(okResponse('回答'));
    await renderReadyPanel();
    await sendText('識別子 NAV-CHAT-ae08');
    await waitFor(() => expect(useCeoChatStore.getState().messages.some((m) => m.content.includes('NAV-CHAT-ae08'))).toBe(true));

    fireEvent(window, new PopStateEvent('popstate'));
    expect(useCeoChatStore.getState().messages).toEqual(CEO_CHAT_GREETING);

    await sendText('識別子 CLOSE-CHAT-f621');
    await waitFor(() => expect(useCeoChatStore.getState().messages.some((m) => m.content.includes('CLOSE-CHAT-f621'))).toBe(true));
    fireEvent(window, new Event(CEO_CHAT_END_EVENT));
    expect(useCeoChatStore.getState().messages).toEqual(CEO_CHAT_GREETING);
  });

  it('タブを隠してもテキスト会話を保持し、音声機能だけ停止する', async () => {
    const pending = deferred<Response>();
    let signal: AbortSignal | undefined;
    mockFetch.mockImplementationOnce((_input, init) => {
      signal = init?.signal as AbortSignal | undefined;
      return pending.promise;
    });
    await renderReadyPanel();
    mockVoiceStop.mockClear();
    mockLiveVoiceStop.mockClear();
    await sendText('識別子 HIDE-CHAT-44c1');
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    const previousVisibility = document.visibilityState;
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    fireEvent(document, new Event('visibilitychange'));
    expect(useCeoChatStore.getState().messages.some((m) => m.content.includes('HIDE-CHAT-44c1'))).toBe(true);
    expect(signal?.aborted).toBe(false);
    expect(mockVoiceStop).toHaveBeenCalled();
    expect(mockLiveVoiceStop).toHaveBeenCalled();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: previousVisibility });

    pending.resolve(okResponse('タブ非表示中の回答') as Response);
    await flush();
    expect(useCeoChatStore.getState().messages.some((m) => m.content === 'タブ非表示中の回答')).toBe(true);
  });

  it('再読込を示すpagehideで履歴を消し、再マウント後も復元しない', async () => {
    mockFetch.mockResolvedValueOnce(okResponse('再読込前の回答'));
    const panel = await renderReadyPanel();
    await sendText('再読込前の質問');
    await waitFor(() => expect(screen.getByText('再読込前の回答')).toBeTruthy());

    fireEvent(window, new Event('pagehide'));
    expect(useCeoChatStore.getState().messages).toEqual(CEO_CHAT_GREETING);
    panel.unmount();
    await renderReadyPanel();
    expect(screen.queryByText('再読込前の質問')).toBeNull();
    expect(screen.queryByText('再読込前の回答')).toBeNull();
  });
});

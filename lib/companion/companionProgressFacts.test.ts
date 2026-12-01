import { stage3StatusOf, stage4StatusOf } from './companionProgressFacts';
import { requestProgressFacts } from './companionProgressClient';

describe('STAGE3の状態（現行の作業版から読む）', () => {
  it('確定の記録があるものだけを確定とする', () => {
    expect(stage3StatusOf({ version: 3, state: { status: 'confirmed', confirmed: { confirmedAt: '2026-11-01' } } })).toBe('confirmed');
  });

  it('確定の記録がなければ、確定の状態でも確定と判定しない', () => {
    expect(stage3StatusOf({ version: 3, state: { status: 'confirmed', confirmed: null } })).toBe('in_progress');
  });

  it('保存の履歴が無ければ未着手、あれば作業中', () => {
    expect(stage3StatusOf({ version: 0, state: { status: 'draft' } })).toBe('not_started');
    expect(stage3StatusOf({ version: 2, state: { status: 'draft' } })).toBe('in_progress');
  });
});

describe('STAGE4の状態（計画書の保存・採用・開始）', () => {
  it('計画書が無ければ未着手', () => {
    expect(stage4StatusOf([])).toBe('not_started');
  });

  it('保存されただけなら保存済み', () => {
    expect(stage4StatusOf([{ started: false, adopted: false, start_info: null }])).toBe('saved');
  });

  it('1件でも採用があれば採用済み', () => {
    expect(stage4StatusOf([{ started: false, adopted: false }, { started: false, adopted: true }])).toBe('adopted');
  });

  it('開始の記録（開始済みの情報つき）があれば開始済み', () => {
    expect(stage4StatusOf([{ started: true, adopted: true, start_info: { startedAt: '2026-11-02' } }])).toBe('started');
  });

  it('開始の印だけで開始情報が無ければ開始と判定しない', () => {
    expect(stage4StatusOf([{ started: true, adopted: true, start_info: null }])).toBe('adopted');
  });
});

describe('進行状態の取得（失敗や不正な値は不明として扱う）', () => {
  const token = async () => 'tok';

  it('正しい値を返せばそのまま使う', async () => {
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify({ stage3: 'confirmed', stage4: 'adopted' }), { status: 200 }));
    const facts = await requestProgressFacts({ companyId: 'c', strategyId: 's', getAccessToken: token, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(facts).toEqual({ stage3: 'confirmed', stage4: 'adopted' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/companion/progress-facts?companyId=c&strategyId=s');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it.each([
    ['権限外などのエラー', new Response('{}', { status: 403 })],
    ['不正な値', new Response(JSON.stringify({ stage3: 'done', stage4: 'adopted' }), { status: 200 })],
  ])('%sは不明（null）', async (_label, res) => {
    const facts = await requestProgressFacts({ companyId: 'c', strategyId: 's', getAccessToken: token, fetchImpl: (async () => res) as unknown as typeof fetch });
    expect(facts).toBeNull();
  });

  it('未ログインでは取得しない', async () => {
    const fetchImpl = jest.fn();
    const facts = await requestProgressFacts({ companyId: 'c', strategyId: 's', getAccessToken: async () => null, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(facts).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

import { activeProjectIdsOf, planProgressOf, stage3StatusOf } from './companionProgressFacts';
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

describe('STAGE4の進行（有効な施策ごとに数える）', () => {
  const departments = [
    { name: '営業', projects: [{ id: 'p1' }, { id: 'p2', lifecycle: { status: 'STOPPED' } }] },
    { name: '開発', projects: [{ id: 'p3' }, { id: 'p4', lifecycle: { status: 'EXCLUDED' } }, { id: 'p5' }] },
  ];

  it('中止・除外された施策は数えない', () => {
    expect(activeProjectIdsOf(departments)).toEqual(['p1', 'p3', 'p5']);
  });

  it('計画書が無い施策は未作成として数える', () => {
    expect(planProgressOf(['p1', 'p3'], [])).toEqual({ activeProjects: 2, notPlanned: 2, saved: 0, adopted: 0, started: 0 });
  });

  it('施策ごとに、保存・採用・開始を1件ずつ数える（1件の開始で全体を開始にしない）', () => {
    const rows = [
      { project_id: 'p1', started: true, adopted: true, start_info: { startedAt: '2026-11-02' } },
      { project_id: 'p3', started: false, adopted: true, start_info: null },
      { project_id: 'p5', started: false, adopted: false, start_info: null },
    ];
    expect(planProgressOf(['p1', 'p3', 'p5'], rows)).toEqual({ activeProjects: 3, notPlanned: 0, saved: 1, adopted: 1, started: 1 });
  });

  it('開始の印だけで開始情報が無ければ開始と判定しない', () => {
    expect(planProgressOf(['p1'], [{ project_id: 'p1', started: true, adopted: true, start_info: null }]))
      .toEqual({ activeProjects: 1, notPlanned: 0, saved: 0, adopted: 1, started: 0 });
  });

  it('計画書の行は、有効な施策に対応するものだけを数える', () => {
    const rows = [{ project_id: 'p-stopped', started: false, adopted: true, start_info: null }];
    expect(planProgressOf(['p1'], rows)).toEqual({ activeProjects: 1, notPlanned: 1, saved: 0, adopted: 0, started: 0 });
  });
});

describe('進行状態の取得（失敗や不正な値は不明として扱う）', () => {
  const token = async () => 'tok';
  const body = {
    stage2: 'confirmed',
    stage2Pending: true,
    stage3: 'in_progress',
    plans: { activeProjects: 2, notPlanned: 0, saved: 1, adopted: 0, started: 1 },
    execution: null,
  };
  const EXECUTION = { cashShortfalls: 0, targetGaps: 0, krMissed: 1, krUnregistered: 0, krAchieved: 2, stalledActions: 0, planGaps: 0 };

  it('正しい値を返せばそのまま使う', async () => {
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    const facts = await requestProgressFacts({ companyId: 'c', strategyId: 's', getAccessToken: token, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(facts).toEqual({ stage2: 'confirmed', stage2Pending: true, stage3: 'in_progress', plans: body.plans, execution: null });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/companion/progress-facts?companyId=c&strategyId=s');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('実行の状態を取得できれば、件数をそのまま使う', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ ...body, execution: EXECUTION }), { status: 200 });
    const facts = await requestProgressFacts({ companyId: 'c', strategyId: 's', getAccessToken: token, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(facts?.execution).toEqual(EXECUTION);
  });

  it('実行の件数が不正なら、取得全体を不明にする', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ ...body, execution: { ...EXECUTION, krMissed: -1 } }), { status: 200 });
    const facts = await requestProgressFacts({ companyId: 'c', strategyId: 's', getAccessToken: token, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(facts).toBeNull();
  });

  it('計画書を取得できていない場合は、計画の進行だけを不明にする', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ ...body, plans: null }), { status: 200 });
    const facts = await requestProgressFacts({ companyId: 'c', strategyId: 's', getAccessToken: token, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(facts?.plans).toBeNull();
  });

  it.each([
    ['権限外などのエラー', new Response('{}', { status: 403 })],
    ['不正な値', new Response(JSON.stringify({ ...body, stage2: 'done' }), { status: 200 })],
    ['計画の件数が不正', new Response(JSON.stringify({ ...body, plans: { activeProjects: 'x' } }), { status: 200 })],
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

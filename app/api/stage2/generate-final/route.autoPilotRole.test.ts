/* eslint-disable @typescript-eslint/no-explicit-any -- DB・OpenAI モックの型は意図的に緩く定義している */
jest.mock('server-only', () => ({}));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({
  ...jest.requireActual('@/lib/server/rbacGuard'),
  getAuthUserIdFromBearer: jest.fn(),
  requireMembership: jest.fn(),
  assertMinRole: jest.fn(),
}));
jest.mock('@/lib/openai', () => ({
  openai: { chat: { completions: { create: jest.fn() } } },
}));
jest.mock('@/lib/server/auditLog', () => ({
  logAuditEvent: jest.fn(async () => undefined),
  extractAuditMetadata: jest.fn(() => ({})),
}));

import { NextRequest } from 'next/server';
import { POST } from './route';
import { openai } from '@/lib/openai';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';

const USER = '99999999-9999-4999-8999-999999999999';
const COMPANY = '11111111-1111-4111-8111-111111111111';
const STRATEGY_ID = '33333333-3333-4333-8333-333333333333';

function setupAdmin(extra = {}) {
  const admin: any = {};
  admin.from = (table: string) => {
    if (table !== 'strategy_data') throw new Error(`unexpected table ${table}`);
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => ({ data: { company_id: COMPANY, ...extra }, error: null }),
    };
    return builder;
  };
  (getSupabaseAdmin as jest.Mock).mockReturnValue(admin);
}

function req(body: unknown) {
  return new NextRequest('http://localhost/api/stage2/generate-final', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.OPENAI_API_KEY = 'test-key';
  setupAdmin();
  (getAuthUserIdFromBearer as jest.Mock).mockResolvedValue(USER);
  (requireMembership as jest.Mock).mockResolvedValue({ userId: USER, companyId: COMPANY, role: 'admin', departmentId: null });
});

test.each(['manager', 'member'] as const)('AutoPilotの最終案は、%s では生成も保存もされない（403）', async (role) => {
  (requireMembership as jest.Mock).mockResolvedValue({ userId: USER, companyId: COMPANY, role, departmentId: null });
  const response = await POST(req({ strategyDataId: STRATEGY_ID, autoPilot: true }));
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'insufficient_role' });
});

test('AutoPilotの最終案は、会社の admin なら権限の段階を通る', async () => {
  const response = await POST(req({ strategyDataId: STRATEGY_ID, autoPilot: true })).catch(() => null);
  expect(requireMembership).toHaveBeenCalledWith(expect.anything(), USER, COMPANY);
  expect(response?.status).not.toBe(403);
});

test('手動の最終案は、manager でも従来どおり権限の段階を通る（AutoPilotの判定は掛けない）', async () => {
  (requireMembership as jest.Mock).mockResolvedValue({ userId: USER, companyId: COMPANY, role: 'manager', departmentId: null });
  const response = await POST(req({ strategyDataId: STRATEGY_ID })).catch(() => null);
  expect(response?.status).not.toBe(403);
});

describe.each([true, false])('最終戦略本文（AutoPilot=%s）', (autoPilot) => {
  const headings = ['なぜ今', 'どう戦う', 'どんな未来', 'どう実行する'];
  const chapterOne =
    '2026年度は売上高114億円に対し、営業損失は約3億円だった。' +
    '金属缶の赤字を放置すれば、受注を増やしても全社の黒字化が遅れる。' +
    'まず製品別・顧客別に利益を失っている箇所を特定し、価格や生産条件の見直しを判断する。';
  const sections = [
    { heading: headings[0], body: chapterOne },
    { heading: headings[1], body: '金属缶の製品別採算を改善し、不動産賃貸の収益を維持する。' },
    { heading: headings[2], body: '安定供給を維持しながら、採算の取れる受注を積み上げられる事業構造を目指す。' },
    { heading: headings[3], body: '営業と製造は、主要品目の受注価格と原価の差を持ち寄り、改善の順番を決める。' },
  ];
  const model = openai.chat.completions.create as jest.Mock;
  const modelResponse = (payload: object) => ({
    choices: [{ message: { content: JSON.stringify(payload) } }],
  });
  const run = (fixture: object = {}) => POST(req({
    strategyDataId: STRATEGY_ID,
    ...(autoPilot ? { autoPilot: true } : {}),
    companyTargets: [{ label: '営業利益', base: 200, unit: '百万円', dueYear: 2029 }],
    businessSegments: [{ name: '金属缶' }, { name: '不動産賃貸' }],
    ceoIntent: '【AutoPilot仮案】CEO仮説マーカー',
    answers12: [{ id: 'ch0-q1', answer: '本人入力マーカー' }, { id: 'ch1-q1', answer: '【仮回答】AI回答マーカー' }],
    storyDraft: [{ title: '第2章', body: '不動産賃貸はFY2025売上構成比50％。' }],
    businessPortfolio: {
      unitType: 'business', periodLabel: 'FY2025', currency: 'JPY', threshold: { growthBaseline: 0, profitBaseline: 0 },
      units: [{ id: '金属缶', name: '金属缶', revenueShare: 50 }, { id: '不動産賃貸', name: '不動産賃貸', revenueShare: 50 }],
    },
    winPatternsCandidate: [{ id: 'oem', name: '外販OEM', rationale: '既存設備を使う', tradeoffs: '需要と追加利益が確認できるまで専用投資を保留' }],
    swotSuggestions: { issueAnalysis: { issues: [
      { id: 'oem', title: '外販OEM', priority: 3 },
      { id: 'profit', title: '赤字回復を優先', priority: 1, content: '金属缶をまず立て直す',
        evidence: '営業損失391.504百万円', impact: '既存利益横ばいなら増分営業利益率91.1％', unknowns: '黒字化後も116.359百万円の上積みが必要' },
    ] } },
    ...fixture,
  }));
  test.each([
    ['日本製罐相当', '金属缶の赤字と不動産賃貸の安定収益', '品質と供給を守る'],
    ['TRYFUT相当', '紙媒体の縮小と新規配信の採算', '継続契約を優先する'],
    ['NGK相当', '素材事業と蓄電事業の資源配分', '資本効率を重視する'],
    ['意思あり', '訪問介護の移動負担', '遠隔地への拡大を見送る'],
    ['意思なし', '宿泊予約の直販比率低下', ''],
    ['技術継承', '熟練者の退職', '人材育成と技術継承にOJTを使う'],
    ['非製造業', '法律相談の初回回答の遅れ', '相談受付を一本化する'],
    ['部門未登録', '顧客対応の引き継ぎ漏れ', ''],
  ])('%s の資料で中計の応答が解析できなくても、正常な4章は返す', async (_, issue, intent) => {
    model.mockReset().mockResolvedValueOnce(modelResponse({ sections })).mockResolvedValueOnce(modelResponse({}));
    const response = await run({
      businessSegments: [], businessPortfolio: undefined, storyDraft: [], winPatternsCandidate: [],
      swotSuggestions: {}, weakness: issue, ceoIntent: '', answers12: intent ? [{ id: 'ch0-q1', answer: intent }] : [],
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.finalStory.slice(1).map((c: { body: string }) => c.body)).toEqual(sections.slice(1).map(s => s.body));
    expect(result._debug.quality).toMatchObject({ review: 'disabled' });
    const source = model.mock.calls[0][0].messages[1].content;
    expect(source).toContain(issue);
    if (intent) expect(source).toContain(intent);
    expect(source).not.toContain('外販OEM');
  });

  test('中計タイムアウトでも採点を挟まず正常な本文を返す', async () => {
    model.mockReset().mockResolvedValueOnce(modelResponse({ sections })).mockRejectedValueOnce(new Error('timeout'));
    const result = await (await run()).json();
    expect(result.finalStory[0].body).toBe(chapterOne);
    expect(result.midtermStrategy).toBeUndefined();
    expect(model).toHaveBeenCalledTimes(2);
    expect(model.mock.calls[1][0].messages[0].content).toContain('中期経営計画');
  });

  test('目標の相違は修正できなければ本文に残し、確定ゲートで止める', async () => {
    const wrong = sections.map((s, i) => i === 2
      ? { ...s, body: '2029年度の営業利益目標は999百万円とする。' } : s);
    model.mockReset()
      .mockResolvedValueOnce(modelResponse({ sections: wrong }))
      .mockResolvedValueOnce(modelResponse({ sections: wrong }))
      .mockResolvedValueOnce(modelResponse({}));
    const response = await run();
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result._debug.quality).toMatchObject({ numericIssues: 1 });
    expect(result.finalStory[2].body).toContain('999');
    expect(model.mock.calls[1][0].messages[1].content).toContain('【作成する章】どんな未来');
  });

  test('時間が残らなければ中計を省略し、正常な4章を返す', async () => {
    let now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      model.mockReset().mockImplementationOnce(async () => {
        now += 83_000;
        return modelResponse({ sections });
      });
      const response = await run();
      expect(response.status).toBe(200);
      expect((await response.json())._debug.quality).toMatchObject({ review: 'disabled' });
      expect(model).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  test('誤った目標だけを修正し、修正版を中計の根拠に使う', async () => {
    const wrong = sections.map((s, i) => i === 2 ? { ...s, body: '2029年度の営業利益目標は999百万円とする。' } : s);
    model.mockReset().mockResolvedValueOnce(modelResponse({ sections: wrong }))
      .mockResolvedValueOnce(modelResponse({ sections: [sections[2]] })).mockResolvedValueOnce(modelResponse({}));
    const result = await (await run()).json();
    expect(result.finalStory[2].body).toBe(sections[2].body);
    expect(model.mock.calls[2][0].messages[1].content).toContain(sections[2].body);
    expect(model.mock.calls[2][0].messages[1].content).not.toContain('999百万円');
  });

  test('確認済みの利益試算をAIが省いた場合は、前提とともに第1章へ反映する', async () => {
    model.mockResolvedValueOnce(modelResponse({ sections })).mockResolvedValueOnce(modelResponse({}));
    const result = await run({
      confirmedYenYears: [2026],
      csvFinanceData: [{ year: 2026, '売上高(円)': 11442246000, '営業利益(円)': -307863000 }],
      companyTargets: [
        { label: '売上高', base: 12000, unit: '百万円', dueYear: 2029 },
        { label: '営業利益', base: 200, unit: '百万円', dueYear: 2029 },
      ],
      businessPortfolio: {
        unitType: 'business', periodLabel: 'FY2026', currency: 'JPY',
        threshold: { growthBaseline: 0, profitBaseline: 0 },
        units: [
          { id: '金属缶', name: '金属缶', revenueShare: 98.57, revenueShareYear: 2026, revenueYen: 11278329000, operatingIncomeYen: -391504000 },
          { id: '不動産賃貸', name: '不動産賃貸', revenueShare: 1.43, revenueShareYear: 2026, revenueYen: 163917000, operatingIncomeYen: 83641000 },
        ],
      },
    });
    expect(result.status).toBe(200);
    const output = await result.json();
    expect(output.finalStory[0].body).not.toContain('既存事業の営業利益が横ばい');
    expect(output.finalStory[0].body).not.toContain('約1.16億円');
    expect(output.longform).not.toContain('約1.16億円');
    const profitMaterial = model.mock.calls[0][0].messages[1].content as string;
    expect(profitMaterial).toContain('補助資料');
    expect(profitMaterial).toContain('約1.16億円');
    expect(model.mock.calls[0][0].reasoning_effort).toBe(autoPilot ? 'low' : 'medium');
  });

  test('業績目標の億円換算は桁を丸めない（175百万円→1.75億円、8百万円→0.08億円）', async () => {
    model.mockReset().mockResolvedValueOnce(modelResponse({ sections })).mockResolvedValueOnce(modelResponse({}));
    await run({
      companyTargets: [
        { label: '売上', base: 175, unit: '百万円', dueYear: 2030 },
        { label: '営業利益', base: 8, unit: '百万円', dueYear: 2030 },
      ],
    });
    const user = model.mock.calls[0][0].messages[1].content as string;
    expect(user).toContain('1.75億円（175百万円）');
    expect(user).toContain('0.08億円（8百万円）');
    expect(user).not.toContain('1.8億円');
  });

  const completePlan = {
    conclusion: '供給力を生かして取引条件を見直す。', midtermConcept: '供給と採算を両立する', portfolioPolicy: '賃貸を維持する',
    targetVisionForMidterm: '品質と安定供給を保ち、採算を確保する。',
    priorityStrategicThemes: ['金属缶の採算回復'],
    companyWideDecisionCriteria: ['顧客需要と追加利益を確認する'],
    deploymentPrinciplesForUnits: ['事業別採算を見て継続や見直しを判断する'],
  };

  test.each(['conclusion', 'portfolioPolicy', 'midtermConcept'] as const)('中計の%sが欠けても本文を維持し、部分的な中計は採用しない', async key => {
    model.mockReset().mockResolvedValueOnce(modelResponse({ sections }))
      .mockResolvedValueOnce(modelResponse({ ...completePlan, [key]: undefined }));
    const result = await (await run()).json();
    expect(result.finalStory[0].body).toBe(chapterOne);
    expect(result.midtermStrategy).toBeUndefined();
    expect(result.conclusion).toBeUndefined();
  });

  test('中計第2パスの完了したJSONを保持し、引き渡しに必要な項目を返す', async () => {
    const midterm = completePlan;
    model.mockImplementation(async (args: { messages: { role: string; content: string }[] }) => {
      const system = args.messages.find(({ role }) => role === 'system')?.content ?? '';

      return modelResponse(system.includes('中期経営計画の設計を支援') ? midterm : { sections });
    });

    const response = await run();
    expect(response.status).toBe(200);
    const output = await response.json();
    expect(output.conclusion).toBe(midterm.conclusion);
    expect(model).toHaveBeenCalledTimes(2);
    expect(output.midtermStrategy).toMatchObject({
      targetVisionForMidterm: '品質と安定供給を保ち、採算を確保する。',
      priorityStrategicThemes: ['金属缶の採算回復'],
      companyWideDecisionCriteria: ['顧客需要と追加利益を確認する'],
      deploymentPrinciplesForUnits: ['事業別採算を見て継続や見直しを判断する'],
    });
    const midtermCall = model.mock.calls.find(([args]: [{ messages: { role: string; content: string }[] }]) =>
      args.messages.some(({ content }) => content.includes('中期経営計画の設計を支援')));
    expect(midtermCall?.[0]).toMatchObject({ max_completion_tokens: 4000, response_format: { type: 'json_object' } });
  });

  test('中計のみの再開では保存済みの同世代・同revisionの本文を使う', async () => {
    setupAdmin({ revision: 12, final_story_edited: sections.map(s => ({ title: s.heading, body: s.body })),
      stage2_final_document_edits: { generation: { id: 'saved', pending: true } } });
    model.mockReset().mockResolvedValueOnce(modelResponse({}));
    expect((await run({ retryGenerationId: 'old', expectedRevision: 12 })).status).toBe(409);
    expect((await run({ retryGenerationId: 'saved', expectedRevision: 11 })).status).toBe(409);
    expect((await run({ retryGenerationId: 'saved', expectedRevision: 12 })).status).toBe(200);
    expect(model).toHaveBeenCalledTimes(1);
    expect(model.mock.calls[0][0].messages[0].content).toContain('中期経営計画');
    expect(model.mock.calls[0][0].messages[1].content).toContain(chapterOne);
  });

  if (autoPilot) test('出力枠で止まっても、残り時間を使って最終案を再生成する', async () => {
    const start = Date.now();
    let millis = start;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => millis);
    try {
      model.mockImplementationOnce(async () => {
        millis = start + 67_000;
        return { choices: [{ finish_reason: 'length', message: { content: null } }] };
      }).mockResolvedValueOnce(modelResponse({ sections })).mockResolvedValueOnce(modelResponse({}));
      const result = await run();
      expect(result.status).toBe(200);
      expect((await result.json()).finalStory).toHaveLength(4);
      expect(model.mock.calls[0][0]).toMatchObject({ reasoning_effort: 'low', max_completion_tokens: 6000 });
      expect(model.mock.calls[0][1].timeout).toBe(42_000);
      expect(model.mock.calls[1][1].timeout).toBe(18_000);
    } finally {
      clock.mockRestore();
    }
  });

  test('欠けた章と執筆指示が入った章だけを再生成し、他の章の本文を維持する', async () => {
    model
      .mockResolvedValueOnce(modelResponse({ sections: [
        sections[0],
        sections[2],
        { ...sections[3], body: '事業セグメントが未入力の場合も成長シフト仮説として書く。' },
      ] }))
      .mockResolvedValueOnce(modelResponse({ sections: [sections[3], sections[1], { ...sections[0], body: '別の本文。' }] }))
      .mockResolvedValueOnce(modelResponse({}));
    const response = await run();
    expect(response.status).toBe(200);
    expect((await response.json()).finalStory.map(({ body }: { body: string }) => body)).toEqual(sections.map(({ body }) => body));
    const repairPrompt = JSON.stringify(model.mock.calls[1][0].messages);
    expect(repairPrompt).toContain('【作成する章】どう戦う、どう実行する');
    expect(repairPrompt).toContain('金属缶');
    expect(repairPrompt).toContain('200');
    const initialPrompt = JSON.stringify(model.mock.calls[0][0].messages);
    expect(initialPrompt).toContain('現状の延長ではなぜ将来の成長や持続性を確保できないのか');
    expect(initialPrompt).toContain('財務の数字は列挙せず');
    expect(initialPrompt).toContain('会社がなぜ変わるのか');
    expect(initialPrompt).toContain('自分の仕事がその実現にどうつながるのか');
    expect(initialPrompt).toContain('社員が日々の仕事で何を変えるかに加え');
    expect(initialPrompt).toContain('各部門の役割、判断基準、情報や知見の受け渡し');
    expect(initialPrompt).toContain('本文は全社員が理解できる平易な日本語');
    expect(initialPrompt).toContain('接点が確認できない事業は、無理に結び付けず、収益基盤や資源配分上の役割を示す');
    expect(initialPrompt).not.toContain('少なくとも1段落で「複数事業を組み合わせて顧客価値を高める戦い方」');
    expect(repairPrompt).toContain('【戦略構想の中心】');
    expect(repairPrompt).toContain('会社がなぜ変わるのか');
    expect(repairPrompt).toContain('社員が日々の仕事で何を変えるかに加え');
    for (const call of model.mock.calls.slice(0, 2)) {
      const user = call[0].messages.find(({ role }: { role: string }) => role === 'user').content as string;
      const handoff = user.split('【たたき台の優先判断・根拠・判断条件（編集内容を反映）】')[1].split('【外部環境分析')[0];
      expect(handoff.indexOf('赤字回復を優先')).toBeLessThan(handoff.indexOf('外販OEM'));
      expect(handoff).toContain('91.1％');
      expect(handoff).toContain('116.359百万円');
      expect(user).toContain('需要と追加利益が確認できるまで専用投資を保留');
      expect(user).not.toContain('売上構成比50％');
      expect(user).not.toContain('売上比50%');
      const [human, hypotheses] = user.split('【AIが作成した未確認の仮回答・方針案（経営者の意思ではない）】');
      expect(human).toContain('本人入力マーカー');
      expect(human).not.toMatch(/AI回答マーカー|CEO仮説マーカー/);
      expect(hypotheses).toContain('AI回答マーカー');
      expect(hypotheses).toContain('CEO仮説マーカー');
    }

    expect(repairPrompt).toContain('財務の数字は列挙せず');
  });

  test('初回の生成が失敗しても、再生成で4章が揃えば返す', async () => {
    model
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(modelResponse({ sections }))
      .mockResolvedValueOnce(modelResponse({}));
    const response = await run();
    expect(response.status).toBe(200);
    expect((await response.json()).finalStory[0].body).toBe(chapterOne);
  });

  test('1回目の章修復後も不足が残る章だけを追加修復し、完成済みの章は置き換えない', async () => {
    model
      .mockResolvedValueOnce(modelResponse({ sections: [
        sections[0],
        { heading: headings[1], body: '' },
        sections[2],
        { ...sections[3], body: '事業セグメントが未入力の場合も成長シフト仮説として書く。' },
      ] }))
      .mockResolvedValueOnce(modelResponse({ sections: [
        { heading: headings[0], body: '別の本文。' },
        sections[1],
        sections[2],
        { heading: headings[3], body: '経営会議では、経営会議や部門レビューを通じて確認する。' },
      ] }))
      .mockResolvedValueOnce(modelResponse({ sections: [
        { heading: headings[0], body: '別の本文。' },
        { heading: headings[1], body: '別の本文。' },
        { heading: headings[2], body: '別の本文。' },
        sections[3],
      ] }))
      .mockResolvedValueOnce(modelResponse({}));
    const response = await run();
    expect(response.status).toBe(200);
    expect((await response.json()).finalStory.map(({ body }: { body: string }) => body)).toEqual(sections.map(({ body }) => body));
    const additionalPrompt = JSON.stringify(model.mock.calls[2][0].messages);
    expect(additionalPrompt).toContain('【作成する章】どう実行する');
    expect(additionalPrompt).not.toContain('【作成する章】どう戦う');
    expect(model.mock.calls[1][1].timeout).toBe(19_000);
    expect(model.mock.calls[2][1].timeout).toBe(15_000);
  });

  test('2回とも章が揃わなければ、定型文で埋めず再開可能なエラーを返す', async () => {
    model.mockResolvedValueOnce(modelResponse({ sections: [
      { heading: headings[0], body: '業種=製造業／売上=—／人数=—\nM=' },
      { heading: headings[1], body: '当社が選ぶべき戦い方は、既存事業を個別に改善し続けることではない。' },
      { heading: headings[2], body: 'したがって第3章では、目指す未来を「顧客から選ばれる理由」として具体化する。' },
      { heading: headings[3], body: '経営会議では、経営会議や部門レビューを通じて確認する。' },
    ] })).mockResolvedValueOnce(modelResponse({ sections: [sections[0]] }))
      .mockResolvedValueOnce(modelResponse({ sections: [sections[0]] }));
    const response = await run();
    expect(response.status).toBe(422);
    const result = await response.json();
    expect(result.code).toBe(autoPilot ? 'autopilot_stage2_story_incomplete' : 'stage2_story_incomplete');
    expect(result.error).toContain('保存済みのたたき台から再開');
    expect(result.finalStory).toBeUndefined();
    expect(model).toHaveBeenCalledTimes(3);
  });
});

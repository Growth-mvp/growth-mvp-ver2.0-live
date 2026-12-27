/* eslint-disable @typescript-eslint/no-explicit-any -- DB・OpenAI モックの型は意図的に緩く定義している */
import { passingReview } from './reviewFixture';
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

import { POST } from './route';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { openai } from '@/lib/openai';
import { getStage2QuestionById } from '@/lib/stage2/questions12';

const USER = '99999999-9999-4999-8999-999999999999';
const COMPANY = '11111111-1111-4111-8111-111111111111';
const STRATEGY_ID = '33333333-3333-4333-8333-333333333333';

function setupAdmin() {
  const admin: any = {};
  admin.from = (table: string) => {
    if (table !== 'strategy_data') throw new Error(`unexpected table ${table}`);
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => ({ data: { company_id: COMPANY }, error: null }),
    };
    return builder;
  };
  (getSupabaseAdmin as jest.Mock).mockReturnValue(admin);
}

function req(body: unknown) {
  return new Request('http://localhost/api/stage2/generate-final', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
    body: JSON.stringify({ strategyDataId: STRATEGY_ID, ...(body as object) }),
  }) as any;
}

async function capturePrompt(answers12: unknown[]): Promise<string> {
  await POST(req({ answers12 }));
  const calls = (openai.chat.completions.create as jest.Mock).mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  return JSON.stringify(calls[0][0].messages);
}

describe('POST /api/stage2/generate-final: 12問のプロンプト反映', () => {
  const originalKey = process.env.OPENAI_API_KEY;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.OPENAI_API_KEY = 'test-key';
    (getAuthUserIdFromBearer as jest.Mock).mockResolvedValue(USER);
    (requireMembership as jest.Mock).mockResolvedValue({ userId: USER, companyId: COMPANY, role: 'manager' });
    setupAdmin();
    (openai.chat.completions.create as jest.Mock).mockResolvedValue({
      choices: [{ message: { content: '{}' } }],
    });
  });

  afterAll(() => {
    process.env.OPENAI_API_KEY = originalKey;
  });

  it('質問文は保存済みの古い文面ではなく、現行IDの質問文でプロンプトに渡る', async () => {
    const prompt = await capturePrompt([
      { id: 'ch1-q1', question: '5年後、どんな商品やサービスが…', answer: '人手不足で作業が止まる' },
    ]);

    expect(prompt).toContain(getStage2QuestionById('ch1-q1')?.question);
    expect(prompt).not.toContain('5年後、どんな商品やサービスが');
    expect(prompt).toContain('人手不足で作業が止まる');
  });

  it('配列の並び順が変わっても、digest は質問IDに対応する意味で作られる', async () => {
    const prompt = await capturePrompt([
      { id: 'ch3-q2', answer: '来月から全社で週次の振り返りを始める' },
      { id: 'ch1-q1', answer: '小規模事業者の受発注がデジタル化を求められる' },
    ]);

    expect(prompt).toContain('futureCustomerIssues');
    expect(prompt).toContain('小規模事業者の受発注がデジタル化を求められる');
    expect(prompt).toContain('firstActions');
    expect(prompt).toContain('来月から全社で週次の振り返りを始める');
  });

  it('複数事業の長い記述は1500字を超えても後半まで渡る', async () => {
    const filler = 'あ'.repeat(2000);
    const longAnswer = `A事業：${filler}。B事業：後半事業の末尾マーカー。`;
    const prompt = await capturePrompt([{ id: 'ch1-q3', answer: longAnswer }]);

    expect(prompt).toContain('後半事業の末尾マーカー');
  });

  it('確定 SWOT の機会は読点で分けず、件数の先頭だけで切らず、末尾の項目まで渡る', async () => {
    const items = Array.from({ length: 12 }, (_, i) => `機会${i + 1}：${'あ'.repeat(120)}`);
    items[0] = '機会1：需要が増える、ただし価格は下がる。';
    items[11] = '機会12：後半の機会マーカー';
    await POST(req({ answers12: [], opportunity: items.join('\n') }));

    const prompt = JSON.stringify((openai.chat.completions.create as jest.Mock).mock.calls[0][0].messages);
    expect(prompt).toContain('ただし価格は下がる');
    expect(prompt).toContain('後半の機会マーカー');
  });

  it('一部だけ回答された場合も生成処理に進む', async () => {
    const res = await POST(req({ answers12: [{ id: 'ch0-q1', answer: '危機' }] }));

    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
    expect(openai.chat.completions.create).toHaveBeenCalled();
  });
});

describe('POST /api/stage2/generate-final: 人材配分・事業区分・STAGE2境界のプロンプト', () => {
  const originalKey = process.env.OPENAI_API_KEY;
  const sectionBody = (extra: string) =>
    `当社は高精度加工と品質保証を基盤に、医療機器メーカーの設計協業へ踏み込むための方針を示す。${extra}` +
    'これにより、経営判断の優先順位を明確にし、資源配分の基準を全社で共有する。'.repeat(12);

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.OPENAI_API_KEY = 'test-key';
    (getAuthUserIdFromBearer as jest.Mock).mockResolvedValue(USER);
    (requireMembership as jest.Mock).mockResolvedValue({ userId: USER, companyId: COMPANY, role: 'manager' });
    setupAdmin();
  });

  afterAll(() => {
    process.env.OPENAI_API_KEY = originalKey;
  });

  it('システムプロンプトに、事業区分の維持・人/お金/時間の確認・戦略仮説の明示・社内工程名の禁止が含まれる', async () => {
    (openai.chat.completions.create as jest.Mock).mockResolvedValue({ choices: [{ message: { content: '{}' } }] });
    await POST(req({ answers12: [{ id: 'ch1-q1', answer: 'A事業：既存市場は縮小' }] }));

    const messages = (openai.chat.completions.create as jest.Mock).mock.calls[0][0].messages;
    const system = messages.find((m: { role: string }) => m.role === 'system').content as string;

    expect(system).toContain('ユーザーが示した事業区分を、勝手に分割・統合・置換しない');
    expect(system).toContain('「人材」「お金・投資」「経営や組織の時間」の3つを必ず確認する');
    expect(system).toContain('「考えられる方向」「戦略仮説」として書き、経営者自身の回答として断定しない');
    expect(system).toContain('その区分を分析単位として優先する');
    expect(system).toContain('A事業とB事業の間で、人・お金・時間をどう配分するかの単位で整理する');
    expect(system).toContain('事業別・部門別の展開に残すもの');
    expect(system).toContain('本文に「STAGE」「ステージ」などの社内工程名');
    expect(system).toContain('業績目標（売上・営業利益）の数値は入力された値をそのまま使い');
  });

  it('12問回答の「人材が不足」は、AIへの入力から削られない', async () => {
    (openai.chat.completions.create as jest.Mock).mockResolvedValue({ choices: [{ message: { content: '{}' } }] });
    await POST(req({
      answers12: [{ id: 'ch1-q4', answer: 'B事業：人材が不足しており、成長に必要な投資余力も限られている。' }],
    }));

    const messages = (openai.chat.completions.create as jest.Mock).mock.calls[0][0].messages;
    expect(JSON.stringify(messages)).toContain('人材が不足しており');
  });

  it('経営課題分析のAI原本は最終戦略に渡さず、経営者が編集した内容だけを参考として反映する', async () => {
    await POST(req({
      swotSuggestions: {
        issueAnalysis: { issues: Array.from({ length: 5 }, (_, index) => ({ id: `latest-${index + 1}`, title: `最新AI課題${index + 1}`, content: 'AI案', priority: index + 1 })) },
        issueEdits: { 'latest-1': { title: '編集後タイトル' }, old: { content: '保持した旧課題' } },
        issueEditBases: { old: { id: 'old', title: '旧課題', content: '旧原本', priority: 2 } },
      },
    }));
    const messages = JSON.stringify((openai.chat.completions.create as jest.Mock).mock.calls[0][0].messages);
    expect(messages).not.toContain('最新AI課題5');
    expect(messages).toContain('経営者が編集した課題の考え（AI分析とは別・参考）');
    expect(messages).toContain('編集後タイトル');
    expect(messages).toContain('保持した旧課題');
  });

  it('経営課題分析の結果を独立した判断条件として渡さず、事業統合の境界は入力のみから示す', async () => {
    (openai.chat.completions.create as jest.Mock).mockResolvedValue({ choices: [{ message: { content: '{}' } }] });
    await POST(req({
      businessSegments: [{ name: '金属缶' }, { name: '自動車部品' }],
      swotSuggestions: { issueAnalysis: { issues: [
        { id: 'issue-oem', title: '外販OEMの需要と採算を確認', scope: 'company', content: '引き合いと追加利益は未確認', priority: 1 },
        { id: 'issue-auto-parts', title: '自動車部品向け新規受注を見直す', scope: 'business', businessName: '自動車部品', content: '同事業の顧客構成を確認', priority: 2 },
      ] } },
    }));

    const messages = (openai.chat.completions.create as jest.Mock).mock.calls[0][0].messages;
    const system = messages.find((message: { role: string }) => message.role === 'system').content as string;
    const user = messages.find((message: { role: string }) => message.role === 'user').content as string;
    expect(user).toContain('複数の企業情報を組み合わせた新しい戦略的な可能性は積極的に提案する');
    expect(user).not.toContain('外販OEMの需要と採算を確認');
    expect(user).not.toContain('経営課題ごとの根拠・対象・条件は、確認済みの事実として他の課題へ流用しない');
    expect(user).toContain('この欄は戦略を構想するための材料であり、実行済みの事実や個別の受注案件の顧客・製品対応関係ではない');
    expect(user).not.toContain('外販OEMと自動車部品向け新規受注を組み合わせる');
  });

  it('AI深掘りの追記は経営者の回答から分離し、重要語にも内部ラベルを入れない', async () => {
    await POST(req({
      answers12: [{
        id: 'ch1-q2',
        answer: '顧客が本当に欲しいのは、空間そのものではなく事業の成果です。\n\n【AI深掘りで追加した考え】\n仮説として、来店と再訪の変化を確かめる。',
      }],
    }));

    const user = (openai.chat.completions.create as jest.Mock).mock.calls[0][0].messages.find((m: { role: string }) => m.role === 'user').content as string;
    expect(user).not.toContain('【AI深掘りで追加した考え】');
    expect(user).toContain('仮説として、来店と再訪の変化を確かめる。');
    expect(user).toContain('顧客が本当に欲しいのは、空間そのものではなく事業の成果です。');
  });

  it('章の見出しに「第1章 なぜ今」のような空白区切りがあっても、本文を章として取り込む', async () => {
    const bodies = [
      '2026年度の業績を踏まえ、金属缶の採算を立て直すことが今の判断の中心になります。売上を増やすだけでは利益は残らず、受注ごとの採算と顧客に届く価値を同時に見直す必要があります。現状の延長では、目標に向けた投資余力そのものが細っていきます。',
      '既存の製造力を、顧客の供給条件に合わせて受注ごとに利益が残る仕事へ組み替えます。',
      '顧客は価格だけでなく供給の確かさで当社を選び、社員は自分の仕事の利益への影響を説明できます。',
      '経営は受注の採算基準を変え、部門は故障や受注の情報を共有して次の判断に活かします。',
    ];
    const content = JSON.stringify({ sections: [
      { heading: '第1章 なぜ今', body: bodies[0] },
      { heading: '第2章 どう戦う', body: bodies[1] },
      { heading: '第3章 どんな未来', body: bodies[2] },
      { heading: '第4章 どう実行する', body: bodies[3] },
    ] });
    (openai.chat.completions.create as jest.Mock).mockResolvedValueOnce({ choices: [{ message: { content } }] });
    const res = await POST(req({ answers12: [{ id: 'ch1-q1', answer: '本人入力' }] }));
    const body = await res.json();
    expect(body.finalStory.map((c: { body: string }) => c.body)).toEqual(bodies);
  });
  it('出力の人材配分の文は残し、入力に根拠のある研修も残す', async () => {
    const content = JSON.stringify({
      sections: [
        { heading: 'なぜ今', body: sectionBody('B事業の人材が不足しており、成長投資の前に人材配分の優先順位を決める必要がある。') },
        { heading: 'どう戦う', body: sectionBody('全社研修を年4回実施し、研修計画を全部門へ展開する。') },
        { heading: 'どんな未来', body: sectionBody('') },
        { heading: 'どう実行する', body: sectionBody('') },
      ],
    });
    (openai.chat.completions.create as jest.Mock).mockResolvedValueOnce({ choices: [{ message: { content } }] }).mockResolvedValueOnce({ choices: [{ message: { content: JSON.stringify(passingReview) } }] });

    const res = await POST(req({ answers12: [{ id: 'ch0-q1', answer: "技術継承のため全社研修を年4回実施" }] }));
    const text = JSON.stringify(await res.json());

    expect(text).toContain('人材配分の優先順位を決める必要がある');
    expect(text).toContain('全社研修を年4回実施');
  });
});

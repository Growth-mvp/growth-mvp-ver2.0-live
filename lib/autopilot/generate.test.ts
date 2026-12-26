import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';
import { generateMidtermDraft, proposeStage2Inputs } from './generate';
import type { Snapshot } from './schema';

const mockCreate = jest.fn();

jest.mock('server-only', () => ({}));
jest.mock('openai', () => ({ __esModule: true, default: jest.fn(() => ({ chat: { completions: { create: mockCreate } } })) }));

const snapshot = {
  companyName: '株式会社サンプル',
  targets: [{ label: '売上高', value: 720_000, unit: '百万円', year: 2029 }],
} as Snapshot;

const midterm = {
  midtermConcept: '採算の改善と成長投資を並行する',
  targetVisionForMidterm: '成長事業を伸ばし既存事業の採算を改善する',
  priorityStrategicThemes: ['既存事業の収益改善'],
  growthStrategy: '成長事業の受注を伸ばす',
  profitImprovementStrategy: '採算性の低い品目を見直す',
  portfolioPolicy: '既存事業の採算回復を優先する',
  companyWideDecisionCriteria: ['投資回収と顧客価値'],
  deploymentPrinciplesForUnits: ['部門ごとに業績指標と担当を定める'],
  conclusion: '選択と判断基準',
};
const answers = Object.fromEntries([...STAGE2_QUESTIONS_12].reverse().map(({ id }) => [id, `${id}の仮回答`]));
const inputProposal = {
  ceoIntent: '競争力を磨く', thought: '得意分野を伸ばす', mission: '顧客の課題を解く', vision: '継続的な成長',
  value: '品質重視', strength: '既存顧客', weakness: '採算性', opportunity: '新しい顧客層', threat: '購買変化',
  answersByQuestionId: answers,
};

const reply = (value: unknown) => ({
  choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }],
  usage: { completion_tokens: 128 },
});

beforeEach(() => mockCreate.mockReset());

test('中計設計の応答が出力上限で途中終了したら、同じ必須項目で1回だけ再生成する', async () => {
  const info = jest.spyOn(console, 'info').mockImplementation();
  mockCreate
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'length', message: { content: '{"midtermConcept":' } }] })
    .mockResolvedValueOnce(reply(midterm));

  try {
    await expect(generateMidtermDraft(snapshot, { finalStory: [] }, new AbortController().signal)).resolves.toEqual(midterm);
    expect(mockCreate).toHaveBeenCalledTimes(2);
    const [first, retry] = mockCreate.mock.calls.map(([request]) => request);
    expect(first.response_format).toMatchObject({
      type: 'json_schema', json_schema: { name: 'autopilot_midterm', strict: true, schema: { required: Object.keys(midterm) } },
    });
    expect(first.max_completion_tokens).toBeGreaterThan(1100);
    expect(retry.max_completion_tokens).toBeGreaterThan(first.max_completion_tokens);
    expect(retry.response_format).toEqual(first.response_format);
    expect(info).toHaveBeenCalledWith('[autopilot] Stage 2 model response', expect.objectContaining({
      name: 'autopilot_midterm', attempt: 'initial', finishReason: 'length', contentLength: 18, validation: 'incomplete',
    }));
    expect(info).toHaveBeenCalledWith('[autopilot] Stage 2 model response', expect.objectContaining({
      name: 'autopilot_midterm', attempt: 'repair', finishReason: 'stop', completionTokens: 128, validation: 'valid',
    }));
  } finally {
    info.mockRestore();
  }
});

test('入力案の回答が欠けたら再生成し、受信順に関係なく12問の正規順で保存できる形にする', async () => {
  const missing = { ...answers };
  delete missing[STAGE2_QUESTIONS_12[0].id];
  mockCreate.mockResolvedValueOnce(reply({ ...inputProposal, answersByQuestionId: missing }))
    .mockResolvedValueOnce(reply(inputProposal));

  const result = await proposeStage2Inputs(snapshot, {}, new AbortController().signal);
  expect(mockCreate).toHaveBeenCalledTimes(2);
  expect(mockCreate.mock.calls[0][0].response_format).toMatchObject({
    type: 'json_schema',
    json_schema: { strict: true, schema: { properties: { answersByQuestionId: { required: STAGE2_QUESTIONS_12.map(({ id }) => id) } } } },
  });
  expect(result.answers).toEqual(STAGE2_QUESTIONS_12.map(({ id }) => ({ id, answer: answers[id] })));
});

test('AIが応答を拒否した場合は自動で再送しない', async () => {
  mockCreate.mockResolvedValueOnce({ choices: [{ finish_reason: 'stop', message: { content: null, refusal: 'refused' } }] });
  await expect(generateMidtermDraft(snapshot, {}, new AbortController().signal)).rejects.toMatchObject({
    name: 'InvalidDraftError', reason: 'refused',
  });
  expect(mockCreate).toHaveBeenCalledTimes(1);
});

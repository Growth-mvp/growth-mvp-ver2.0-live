import { POST } from './route';

const mockCreate = jest.fn();
jest.mock('openai', () => ({ __esModule: true, default: jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockCreate } } })) }));
jest.mock('@/lib/companyKnowledge/adminAuth', () => ({
  authorizeCompanyKnowledgeAdmin: async () => ({ companyId: '11111111-1111-4111-8111-111111111111', userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', admin: {} }),
  knowledgeJson: (body: object, status = 200) => Response.json(body, { status }),
}));

const result = {
  kind: 'action_guidelines', title: '架空の行動指針', summary: '顧客の課題を先に確認する。',
  effectiveFrom: null, effectiveUntil: null, targetJobTitles: [], targetGrades: [], surveyName: null,
  surveyPeriodFrom: null, surveyPeriodUntil: null, surveyQuestions: [], targetPopulation: null, usageScope: null,
  sections: [{ heading: '行動', content: '顧客の課題を先に確認する。', sourceRef: 'テキスト資料' }], surveyInterpretations: [], adminWarnings: [],
};

function pasted(text: string, sourceKind?: string) {
  const form = new FormData();
  form.set('companyId', '11111111-1111-4111-8111-111111111111');
  if (sourceKind) form.set('sourceKind', sourceKind);
  form.set('text', text);
  return new Request('http://localhost/api/admin/company-knowledge/import', { method: 'POST', body: form }) as unknown as import('next/server').NextRequest;
}

describe('company knowledge: pasted text goes through the same analysis and safety checks as a file', () => {
  beforeEach(() => { process.env.OPENAI_API_KEY = 'fixture-key'; mockCreate.mockReset(); });

  it('analyzes pasted text with the same external-AI path and returns an editable draft', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: JSON.stringify(result) } }] });
    const response = await POST(pasted('顧客の課題を先に確認する。連絡先は contact@example.test です。', 'action_guidelines') as never) as Response;
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.status).toBe('review');
    expect(body.draft.kind).toBe('action_guidelines');
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockCreate.mock.calls[0][0].messages)).not.toContain('contact@example.test');
  });

  it('asks for the kind before sending pasted text when the kind is ambiguous', async () => {
    const response = await POST(pasted('社内で共有する資料です。') as never) as Response;
    expect(await response.json()).toMatchObject({ status: 'kind_review_required' });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('keeps individual appraisal wording out of external AI by holding the paste before the model call', async () => {
    const response = await POST(pasted('田中さんの個人別査定は月給30万円にする。', 'evaluation_criteria') as never) as Response;
    expect(response.status).toBe(200);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

import { expandCompanyKnowledgeQuery, parseCompanyKnowledgeIntent, selectCatalogForJudge, shouldExpandCompanyKnowledgeQuery, type CompanyKnowledgeCatalogItem } from './queryIntent';

const catalog: CompanyKnowledgeCatalogItem[] = [
  { id: 'a1', kind: 'evaluation_criteria', title: '人事評価制度', summary: '成果と共通貢献を評価する。' },
  { id: 'a2', kind: 'action_guidelines', title: '行動指針', summary: '顧客課題を先に確認する。' },
];
const aliases = new Map([['c1', 'a1'], ['c2', 'a2']]);

describe('company knowledge query intent', () => {
  it('requests semantic expansion for vague employee相談 and skips explicit fact lookups', () => {
    expect(shouldExpandCompanyKnowledgeQuery('最近、仕事を頑張る意味が分からない')).toBe(true);
    expect(shouldExpandCompanyKnowledgeQuery('評価基準の配点を教えて')).toBe(false);
  });

  it('maps the model aliases back to catalog ids and drops unseen aliases', () => {
    expect(parseCompanyKnowledgeIntent('{"relevant":true,"clarify":false,"itemIds":["c1","c9"],"searchTerms":["共通貢献"]}', aliases)).toEqual({
      relevant: true, clarify: false, itemIds: ['a1'], searchTerms: ['共通貢献'],
    });
  });

  it('treats clarify or an empty selection as no relevant material', () => {
    expect(parseCompanyKnowledgeIntent('{"relevant":true,"clarify":true,"itemIds":["c1"],"searchTerms":[]}', aliases)).toMatchObject({ relevant: false, clarify: true, itemIds: ['a1'] });
    expect(parseCompanyKnowledgeIntent('{"relevant":true,"clarify":false,"itemIds":[],"searchTerms":[]}', aliases)).toMatchObject({ relevant: false, itemIds: [] });
  });

  it('accepts only bounded, plain Japanese search terms', () => {
    expect(parseCompanyKnowledgeIntent('{"relevant":true,"itemIds":["c2"],"searchTerms":["営業 制作 連携","<unsafe>","x"]}', aliases)?.searchTerms).toEqual(['営業 制作 連携']);
    expect(parseCompanyKnowledgeIntent('not json', aliases)).toBeNull();
  });

  it('sends short aliases, not ids, in the same single call and fails closed to null', async () => {
    const create = jest.fn().mockResolvedValue({ choices: [{ message: { content: '{"relevant":true,"clarify":false,"itemIds":["c2"],"searchTerms":["顧客課題"]}' } }] });
    const client = { chat: { completions: { create } } } as never;
    await expect(expandCompanyKnowledgeQuery(client, '上司との関係に悩んでいる', catalog)).resolves.toEqual({
      relevant: true, clarify: false, itemIds: ['a2'], searchTerms: ['顧客課題'],
    });
    expect(create).toHaveBeenCalledTimes(1);
    const request = create.mock.calls[0][0];
    expect(request).toEqual(expect.objectContaining({ model: 'gpt-6-luna', max_completion_tokens: 768 }));
    const sent = String(request.messages[1].content);
    expect(sent).toContain('approved_material_catalog');
    expect(sent).toContain('"id":"c1"');
    expect(sent).not.toContain('"id":"a1"');
    expect(create).toHaveBeenCalledWith(expect.anything(), { timeout: 8000 });
    const failing = { chat: { completions: { create: jest.fn().mockRejectedValue(new Error('fixture failure')) } } } as never;
    await expect(expandCompanyKnowledgeQuery(failing, '相談の文章', catalog)).resolves.toBeNull();
  });

  it('sends survey questions with the survey item so the judgement can match question by question', async () => {
    const create = jest.fn().mockResolvedValue({ choices: [{ message: { content: '{"relevant":false,"clarify":false,"itemIds":[],"searchTerms":[]}' } }] });
    const client = { chat: { completions: { create } } } as never;
    await expandCompanyKnowledgeQuery(client, '上司に意見を聞いてもらえない', [
      { id: 's1', kind: 'survey_summary', title: '社員意識調査', summary: '2026年の集計。', surveyQuestions: ['上司は自分の意見を聞いてくれる'] },
    ]);
    expect(String(create.mock.calls[0][0].messages[1].content)).toContain('上司は自分の意見を聞いてくれる');
  });

  it('keeps at most the catalog limit, ordered by overlap with the consultation, and reports what was left out', () => {
    const many: CompanyKnowledgeCatalogItem[] = Array.from({ length: 35 }, (_v, i) => ({
      id: `x${i}`, kind: 'other_internal_material', title: `資料${i}`, summary: i === 34 ? '上司と意見の伝え方' : '無関係な内容',
    }));
    const selected = selectCatalogForJudge('上司に意見を伝えたい', many);
    expect(selected.items).toHaveLength(30);
    expect(selected.items[0].id).toBe('x34');
    expect(selected.truncated).toBe(5);
  });
});

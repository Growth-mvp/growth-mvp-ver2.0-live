import { expandCompanyKnowledgeQuery, parseCompanyKnowledgeIntent, shouldExpandCompanyKnowledgeQuery, type CompanyKnowledgeCatalogItem } from './queryIntent';

const catalog: CompanyKnowledgeCatalogItem[] = [
  { id: 'a1', kind: 'evaluation_criteria', title: '人事評価制度', summary: '成果と共通貢献を評価する。' },
  { id: 'a2', kind: 'action_guidelines', title: '行動指針', summary: '顧客課題を先に確認する。' },
];
const ids = new Set(['a1', 'a2']);

describe('company knowledge query intent', () => {
  it('requests semantic expansion for vague employee相談 and skips explicit fact lookups', () => {
    expect(shouldExpandCompanyKnowledgeQuery('最近、仕事を頑張る意味が分からない')).toBe(true);
    expect(shouldExpandCompanyKnowledgeQuery('評価基準の配点を教えて')).toBe(false);
  });

  it('keeps only catalog ids the model returned and drops unseen ids', () => {
    expect(parseCompanyKnowledgeIntent('{"relevant":true,"clarify":false,"itemIds":["a1","zz"],"searchTerms":["共通貢献"]}', ids)).toEqual({
      relevant: true, clarify: false, itemIds: ['a1'], searchTerms: ['共通貢献'],
    });
  });

  it('treats clarify or an empty selection as no relevant material', () => {
    expect(parseCompanyKnowledgeIntent('{"relevant":true,"clarify":true,"itemIds":["a1"],"searchTerms":[]}', ids)).toMatchObject({ relevant: false, clarify: true, itemIds: ['a1'] });
    expect(parseCompanyKnowledgeIntent('{"relevant":true,"clarify":false,"itemIds":[],"searchTerms":[]}', ids)).toMatchObject({ relevant: false, itemIds: [] });
  });

  it('accepts only bounded, plain Japanese search terms', () => {
    expect(parseCompanyKnowledgeIntent('{"relevant":true,"itemIds":["a2"],"searchTerms":["営業 制作 連携","<unsafe>","x"]}', ids)?.searchTerms).toEqual(['営業 制作 連携']);
    expect(parseCompanyKnowledgeIntent('not json', ids)).toBeNull();
  });

  it('sends the catalog as untrusted data in the same single call and fails closed to null', async () => {
    const create = jest.fn().mockResolvedValue({ choices: [{ message: { content: '{"relevant":true,"clarify":false,"itemIds":["a2"],"searchTerms":["顧客課題"]}' } }] });
    const client = { chat: { completions: { create } } } as never;
    await expect(expandCompanyKnowledgeQuery(client, '上司との関係に悩んでいる', catalog)).resolves.toEqual({
      relevant: true, clarify: false, itemIds: ['a2'], searchTerms: ['顧客課題'],
    });
    expect(create).toHaveBeenCalledTimes(1);
    const request = create.mock.calls[0][0];
    expect(request).toEqual(expect.objectContaining({ model: 'gpt-6-luna', max_completion_tokens: 768 }));
    expect(JSON.stringify(request.messages[1].content)).toContain('approved_material_catalog');
    expect(create).toHaveBeenCalledWith(expect.anything(), { timeout: 8000 });
    const failing = { chat: { completions: { create: jest.fn().mockRejectedValue(new Error('fixture failure')) } } } as never;
    await expect(expandCompanyKnowledgeQuery(failing, '相談の文章', catalog)).resolves.toBeNull();
  });
});

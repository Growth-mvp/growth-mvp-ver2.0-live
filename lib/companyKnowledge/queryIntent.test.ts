import { expandCompanyKnowledgeQuery, parseCompanyKnowledgeIntent, shouldExpandCompanyKnowledgeQuery } from './queryIntent';

describe('company knowledge query intent', () => {
  it('requests semantic expansion for vague employee相談 and skips explicit fact lookups', () => {
    expect(shouldExpandCompanyKnowledgeQuery('最近、仕事を頑張る意味が分からない')).toBe(true);
    expect(shouldExpandCompanyKnowledgeQuery('評価基準の配点を教えて')).toBe(false);
  });

  it('accepts only bounded, plain Japanese search terms', () => {
    expect(parseCompanyKnowledgeIntent('{"relevant":true,"searchTerms":["営業 制作 連携","<unsafe>","x"]}')).toEqual({
      relevant: true,
      searchTerms: ['営業 制作 連携'],
    });
    expect(parseCompanyKnowledgeIntent('not json')).toBeNull();
  });

  it('uses Luna and fails open to the existing search path when output is invalid', async () => {
    const create = jest.fn().mockResolvedValue({ choices: [{ message: { content: '{"relevant":true,"searchTerms":["評価制度","部門連携"]}' } }] });
    const client = { chat: { completions: { create } } } as never;
    await expect(expandCompanyKnowledgeQuery(client, '相談の文章')).resolves.toEqual({ relevant: true, searchTerms: ['評価制度', '部門連携'] });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-6-luna', max_completion_tokens: 256 }), { timeout: 2000 });
    const failing = { chat: { completions: { create: jest.fn().mockRejectedValue(new Error('fixture failure')) } } } as never;
    await expect(expandCompanyKnowledgeQuery(failing, '相談の文章')).resolves.toBeNull();
  });
});

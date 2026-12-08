const ORIGINAL = process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS;

describe('承認APIの公開スイッチ', () => {
  afterEach(() => {
    process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS = ORIGINAL;
  });

  it('OFFのとき、どの操作も承認せず 403 を返す（認証の前に止める）', async () => {
    process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS = 'false';
    const { POST } = await import('./route');
    const res = await POST(new Request('http://localhost/api/ai-operations/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer x' },
      body: JSON.stringify({ companyId: 'c', strategyId: 's', operation: 'stage5.kr' }),
    }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'write_operations_disabled' });
  });
});

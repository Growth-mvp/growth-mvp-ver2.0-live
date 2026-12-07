import { buildSavePayload, useStrategyStore } from './strategyStore';

describe('既存の文章を空欄にして保存する', () => {
  beforeEach(() => {
    useStrategyStore.setState({ vision: '既存のビジョン', mission: '', explicitlyClearedKeys: [] } as any);
  });

  it('利用者が空欄にした項目だけ、空値として保存ペイロードに含める', () => {
    useStrategyStore.getState().setMVV({ vision: '' });
    const payload = buildSavePayload(useStrategyStore.getState() as any) as Record<string, unknown>;
    expect(payload.vision).toBe('');
    expect('mission' in payload).toBe(false);
  });

  it('未入力のまま（編集していない）項目は空値として送らない', () => {
    const payload = buildSavePayload(useStrategyStore.getState() as any) as Record<string, unknown>;
    expect('vision' in payload).toBe(true);
    expect(payload.vision).toBe('既存のビジョン');
    expect('mission' in payload).toBe(false);
  });

  it('空欄にした後に文字を入れ直すと、空値の指定は取り消される', () => {
    useStrategyStore.getState().setMVV({ vision: '' });
    useStrategyStore.getState().setMVV({ vision: '新しい内容' });
    expect(useStrategyStore.getState().explicitlyClearedKeys).not.toContain('vision');
  });
});

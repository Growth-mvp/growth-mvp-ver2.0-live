import { parseStage5ProgressCommentIntent } from './stage5ProgressComment';

describe('STAGE5 進捗メモの明示操作', () => {
  it('案件・実施事項・変更後コメントを特定する', () => {
    expect(parseStage5ProgressCommentIntent('「配送改善」の実施事項「検品工程を見直す」の進捗メモを「検証を開始。金曜に結果を共有。」に更新して'))
      .toEqual({ actionTitle: '検品工程を見直す', comment: '検証を開始。金曜に結果を共有。' });
  });

  it('選択中案件を前提に実施事項だけを指定できる', () => {
    expect(parseStage5ProgressCommentIntent('実施事項「検品工程を見直す」の進捗コメントを「検証中」に更新して'))
      .toEqual({ actionTitle: '検品工程を見直す', comment: '検証中' });
  });

  it.each([
    '進捗メモはどう書けばよいですか？',
    '「配送改善」の実施事項「検品工程を見直す」の進捗メモを「検証中」にすべきですか？',
    '進捗を更新して',
  ])('相談や曖昧な依頼 %s は操作にしない', (text) => {
    expect(parseStage5ProgressCommentIntent(text)).toBeNull();
  });
});

import { chooseAuthoritativeAnswers2, resolveAnswers2Authority } from './answers2Authority';

describe('answers2の正本選択', () => {
  const current = [{ chapterIndex: 1, steps: [{ answer: 'current' }] }];
  const legacy = [{ chapterIndex: 1, steps: [{ answer: 'legacy' }] }];

  it('本体のみの回答を使う', () => expect(chooseAuthoritativeAnswers2(current, null)).toEqual(current));
  it('旧本体に回答がない場合のみ副表を使う', () => expect(chooseAuthoritativeAnswers2(null, legacy)).toEqual(legacy));
  it('両方一致する場合も本体を使う', () => expect(chooseAuthoritativeAnswers2(current, current)).toEqual(current));
  it('両方不一致なら本体を使い、旧値を復活させない', () => expect(chooseAuthoritativeAnswers2(current, legacy)).toEqual(current));
  it('本体空・副表ありは消さずに旧回答を表示し、移行確認を要求する', () => {
    expect(resolveAnswers2Authority([], legacy)).toEqual({
      answers: legacy,
      status: 'ambiguous_empty_main_with_legacy',
      requiresMigrationReview: true,
    });
    expect(chooseAuthoritativeAnswers2([], legacy)).toEqual(legacy);
  });
  it('本体空・副表空は意図した空として扱う', () => {
    expect(resolveAnswers2Authority([], [])).toEqual({
      answers: [],
      status: 'main',
      requiresMigrationReview: false,
    });
  });
  it('副表のみの旧企業データは維持する', () => expect(chooseAuthoritativeAnswers2(undefined, legacy)).toEqual(legacy));
});

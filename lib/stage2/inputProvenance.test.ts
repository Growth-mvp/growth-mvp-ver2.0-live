import { splitDeepDiveAddition, splitStage2Answers } from './inputProvenance';

describe('splitStage2Answers', () => {
  it('AI深掘りの追記を人の回答から分離し、AI提案として別に扱う', () => {
    const answer = '金属缶は赤字が続いている。\n\n【AI深掘りで追加した考え】\n仮説として、受注ごとの採算を見直す。';
    const { human, ai } = splitStage2Answers([{ id: 'ch0-q1', answer }]);

    expect(human).toEqual([{ id: 'ch0-q1', answer: '金属缶は赤字が続いている。' }]);
    expect(ai).toEqual([{ id: 'ch0-q1', answer: '仮説として、受注ごとの採算を見直す。' }]);
  });

  it('AI深掘りの追記がない回答は、そのまま人の回答に残す', () => {
    const { human, ai } = splitStage2Answers([{ id: 'ch1-q1', answer: '小ロット受注を伸ばす。' }]);

    expect(human).toEqual([{ id: 'ch1-q1', answer: '小ロット受注を伸ばす。' }]);
    expect(ai).toEqual([]);
  });

  it('仮回答の接頭辞は従来どおりAI提案として扱う', () => {
    const { human, ai } = splitStage2Answers([{ id: 'ch2-q1', answer: '【仮回答】既存市場を守る。' }]);

    expect(human).toEqual([]);
    expect(ai).toEqual([{ id: 'ch2-q1', answer: '【仮回答】既存市場を守る。' }]);
  });
});

describe('splitDeepDiveAddition', () => {
  it('追記が複数ある場合も、本文と追記を分けて返す', () => {
    const text = '本文\n\n【AI深掘りで追加した考え】\n一つ目\n\n【AI深掘りで追加した考え】\n二つ目';
    expect(splitDeepDiveAddition(text)).toEqual({ human: '本文', addition: '一つ目\n二つ目' });
  });
});

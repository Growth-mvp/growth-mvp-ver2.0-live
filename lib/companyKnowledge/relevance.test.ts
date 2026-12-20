import { buildCompanyKnowledgeContextBlock, companyKnowledgeSearchTokens } from './retriever';

describe('company knowledge relevance rules', () => {
  it('does not use grammar fragments or consultation-generic words as search tokens', () => {
    const tokens = companyKnowledgeSearchTokens('最近、仕事を頑張っているのに評価されない気持ちを相談したい');
    for (const generic of ['ている', 'ない', '仕事', '相談', '気持ち']) expect(tokens).not.toContain(generic);
    expect(tokens).toContain('評価');
  });

  it('answers with the rules that keep material tied to the stated concern', () => {
    const block = buildCompanyKnowledgeContextBlock([{
      chunk: { docId: 'company:survey_summary:x', title: '集計', chunkId: 'x', content: '分類: 社員アンケートの承認済み集計\n承認済み要約: 平均2.6', tokensApprox: 1, headings: [] },
      score: 0.5,
      reasons: [],
    }]);
    expect(block).toContain('相談者が本文で話している悩みや状況に関係する場合だけ');
    expect(block).toContain('集計は個人の状況の証明ではありません');
    expect(block).toContain('資料の記述から相談者の問題を決めつけないでください');
    expect(block).toContain('尺度の方向が未確認の設問では、平均値から満足度・不満・評価の実感・組織の問題などを推測せず');
    expect(block).toContain('「同じような悩みを持つ社員がいる」とは、資料に明記された集計や記述で裏付けられる場合だけ');
    expect(block).toContain('STAGE2のValues（経営理念・価値観）は戦略側の定義で、別の資料です');
    expect(block).toContain('毎回の出典表示や複数資料への言及、全体最適の枠組みでの回答は求めません');
  });

  it('adds nothing when there is no hit', () => {
    expect(buildCompanyKnowledgeContextBlock([])).toBe('');
  });
});

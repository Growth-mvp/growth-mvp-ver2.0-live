import { buildOperationGuidance, classifyQuestion, detectOperationIntent } from './guidance';

describe('質問の分類（操作・経営・複合）', () => {
  it.each([
    ['初めて使うんだけど、何から始めたらいい？', 'operation'],
    ['私は宅配の配達を担当している社員です。毎日、初めて行く住所が分かりにくくて困っています。', 'none'],
    ['この画面では何をすればいい？', 'operation'],
    ['SWOT分析って何？ どうすればいいの？', 'operation'],
    ['経営計画書を作りたい。', 'operation'],
    ['組織変革ルームは何のためにあるの？', 'operation'],
    ['そんなボタンが見当たらないけど？', 'operation'],
    ['保存するにはどうすればいい？', 'operation'],
    ['次は何をすればいい？', 'operation'],
  ])('操作の質問：%s', (q, kind) => {
    expect(classifyQuestion(q)).toBe(kind);
  });

  it.each([
    ['この戦略で本当に売上が伸びるの？'],
    ['社員が全然動いてくれない。どうすればいい？'],
    ['売上を伸ばすには？'],
    ['利益を増やすために、どう考えればいい？'],
    ['新規事業を作りたいけど、市場は大丈夫？'],
    ['営業を強化すれば売上は伸びる？'],
    ['社員のやる気を上げるにはどうすればいい？'],
    ['戦略の方向性を決めるには？'],
    ['STAGE2の戦略は本当に正しい？'],
  ])('経営相談（操作にならない）：%s', (q) => {
    expect(classifyQuestion(q)).toBe('consult');
    expect(detectOperationIntent(q)).toBe(false);
    expect(buildOperationGuidance({ screenId: 'stage2', query: q, role: 'admin' }).text).toBe('');
  });

  it.each([
    ['経営計画書を作りたい。この戦略で売上は伸びる？'],
    ['STAGE2のたたき台を生成して、売上が伸びるか判断したい'],
  ])('複合の質問（操作と経営相談を含む）：%s', (q) => {
    expect(classifyQuestion(q)).toBe('compound');
    expect(detectOperationIntent(q)).toBe(true);
  });

  it('妥当性を尋ねる人事・組織の相談は操作にせず、操作ガイドも出さない', () => {
    const q = '人事部として、各部門の社員に必要なスキルを洗い出し、研修計画を作ろうと考えています。この進め方でよいでしょうか？';
    expect(classifyQuestion(q)).toBe('none');
    expect(detectOperationIntent(q)).toBe(false);
    expect(buildOperationGuidance({ screenId: null, query: q, role: 'admin' }).text).toBe('');
  });

  it('画面・STAGEの語がある「でよいか」は、操作の確認として扱う', () => {
    expect(classifyQuestion('STAGE4の入力の進め方はこれでよいか？')).toBe('operation');
  });

  it('対象のない、どうすれば は操作にしない（経営の悩みとして扱う）', () => {
    expect(classifyQuestion('どうすればいい？')).toBe('none');
  });

  it.each([
    ['経営者の思いの欄に『地域の仕事を守り続ける会社』と入力してください。'],
    ['経営課題として「新規顧客の獲得力が弱い」を追加して'],
    ['STAGE2の経営者の思いを「地域の仕事を守り続ける会社」に変更してください'],
  ])('明確な入力・追加の依頼は、操作の説明ではなく実行の依頼として扱う：%s', (q) => {
    expect(classifyQuestion(q)).not.toBe('operation');
    expect(buildOperationGuidance({ screenId: 'stage1', query: q, role: 'admin' }).text).toBe('');
  });

  it.each([
    ['経営者の思いの欄の入力方法を教えて'],
    ['入力方法を教えて'],
    ['STAGE2の入力方法は？'],
  ])('入力方法の質問は、操作の説明として扱う：%s', (q) => {
    expect(classifyQuestion(q)).toBe('operation');
  });

  it.each([
    ['うちの会社は何から手を付けるべきだろう？'],
    ['次は何をすればよいと思う？'],
    ['限られた予算を何に使うべきだろう？'],
    ['宅配事業は本当に儲かるのかな？'],
    ['社員がなかなか主体的に動いてくれないんだよ。'],
    ['でも、社員は今の仕事で手一杯なんですよ。'],
    ['上司になかなか自分の意見を言えません。'],
    ['詳細に分析して、根拠も示してください。'],
  ])('日常語（何から・次は・使う）だけでは操作にしない：%s', (q) => {
    expect(classifyQuestion(q)).not.toBe('operation');
    expect(buildOperationGuidance({ screenId: 'home', query: q, role: 'admin' }).text).toBe('');
  });

  it('経営課題の登録の質問は、操作案内として扱う', () => {
    expect(classifyQuestion('御社の経営課題をどこから登録すればよいですか？')).toBe('operation');
  });

  it('複合の質問は、関係のない操作を補足に入れない（トップ画面の成果グラフを混ぜない）', () => {
    const r = buildOperationGuidance({
      screenId: 'home',
      query: '今の経営課題についてどう思う？ 必要なら修正したい。',
      role: 'admin',
    });
    expect(r.text).not.toContain('STAGE6｜成果を確かめる');
    expect(r.text).not.toContain('登録されていません');
  });
});

describe('対象が特定できない操作（推測しない）', () => {
  it('「そんなボタン」は、ボタン名か画面を一つだけ尋ねる', () => {
    const r = buildOperationGuidance({ screenId: 'stage1', query: 'そんなボタンが見当たらないけど？', role: 'member' });
    expect(r.operationCount).toBe(0);
    expect(r.text).toContain('特定できません');
    expect(r.text).toContain('どちらか一つだけを尋ねてください');
  });

  it('画面が不明でも、ボタンを特定できないときは尋ねる（画面名の推測はしない）', () => {
    const r = buildOperationGuidance({ screenId: null, query: 'このボタンはどこ？', role: 'admin' });
    expect(r.operationCount).toBe(0);
    expect(r.text).toContain('特定できません');
  });

  it('登録された操作名を含む質問は、その操作の画面を案内する（推測ではなく登録の一致）', () => {
    const r = buildOperationGuidance({ screenId: 'stage2', query: '分析を更新するには？', role: 'admin' });
    expect(r.text).toContain('■ STAGE1 会社の現状はどうか（/stage1）');
    expect(r.text).toContain('「分析を更新」');
  });
});

describe('初心者向けの見せ方', () => {
  it('手順は、各操作で最大3つまで示し、残りは追加質問で説明する', () => {
    const r = buildOperationGuidance({
      screenId: 'stage2',
      query: 'STAGE2のAIともう一段掘り下げるにはどうすればいい？',
      role: 'admin',
    });
    expect(r.text).toContain('「AIともう一段掘り下げる」');
    expect(r.text).toContain('（残りの手順は、追加で尋ねられたら説明してください）');
    const line = r.text.split('\n').find((l) => l.startsWith('  手順:')) ?? '';
    expect((line.match(/\d\. /g) ?? []).length).toBeLessThanOrEqual(3);
  });

  it('回答原則に、目的と1〜3手順、推測の例の明記を含む', () => {
    const r = buildOperationGuidance({ screenId: 'stage1', query: 'この画面では何をすればいい？', role: 'admin' });
    expect(r.text).toContain('目的を先に示し、次の1〜3手順だけ');
    expect(r.text).toContain('「例（推測）」と明記する');
  });
});

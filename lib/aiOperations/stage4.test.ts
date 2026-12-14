import { dueYmFrom, goalAfter, matchAction, monthOnlyClarifyOf, parseStage4Intent } from './stage4';

describe('parseStage4Intent', () => {
  it.each([
    ['このプロジェクトの実行計画書を作って', 'generate'],
    ['宅配事業の実行計画書を作成して', 'generate'],
    ['目的に、地域顧客の利便性向上を追加して', 'goal'],
    ['この実施事項の期限を来年3月末に変更して', 'due'],
    ['実施事項に、配送ルートの見直しを追加して', 'action-add'],
    ['この内容で保存して', 'save'],
    ['どちらかの期限を変えて', 'due'],
  ])('「%s」は %s', (text, kind) => {
    expect(parseStage4Intent(text)?.kind).toBe(kind);
  });

  it('目的の追加では、追加する文を取り出す', () => {
    expect(parseStage4Intent('目的に、地域顧客の利便性向上を追加して')).toEqual({ kind: 'goal', addition: '地域顧客の利便性向上' });
  });

  it('期限の変更では、対象の語句と期限の文を取り出す', () => {
    expect(parseStage4Intent('実施事項の配送ルートの見直しの期限を来年3月末に変更して')).toEqual({
      kind: 'due',
      actionHint: '配送ルートの見直し',
      dueText: '来年3月末',
    });
  });

  it('質問や関係のない文は対象にしない', () => {
    expect(parseStage4Intent('実行計画の進め方を教えてください')).toBeNull();
    expect(parseStage4Intent('宅配事業の戦略を考えたい')).toBeNull();
  });

  it('能力を尋ねる質問は、作成・変更の操作にしない', () => {
    expect(parseStage4Intent('実行計画を作成できますか？')).toBeNull();
    expect(parseStage4Intent('あなたは相談や助言だけでなく、実際に戦略や実行計画を作成したり、登録内容を変更したりすることもできるのですか？')).toBeNull();
    expect(parseStage4Intent('KPI「顧客継続率」の目標を25％に変更できますか？')).toBeNull();
  });

  it('作成の支援の依頼と、具体的な作成の依頼は、操作として区別する', () => {
    expect(parseStage4Intent('実行計画の作成を支援してほしい')).toBeNull();
    expect(parseStage4Intent('宅配事業の実行計画を作成して')?.kind).toBe('generate');
  });

  it('既存の実施事項の名称変更を解析し、相談は操作にしない', () => {
    expect(parseStage4Intent('実施事項の配送ルートの見直しを「配送ルート最適化」に変更して')).toEqual({
      kind: 'action-title', actionHint: '配送ルートの見直し', title: '配送ルート最適化',
    });
    expect(parseStage4Intent('実施事項の名称について相談したい')).toBeNull();
  });

  it('実施事項の担当・主な内容・成果物・完了条件の明示編集を解析する', () => {
    expect(parseStage4Intent('実施事項「配送ルートの見直し」の担当者を「物流部の担当者」に変更して'))
      .toEqual({ kind: 'action-field', actionHint: '配送ルートの見直し', field: 'owner', value: '物流部の担当者' });
    expect(parseStage4Intent('行動「配送ルートの見直し」の主な内容を「曜日別の配送量を集計し、便を組み替える」に修正して'))
      .toEqual({ kind: 'action-field', actionHint: '配送ルートの見直し', field: 'content', value: '曜日別の配送量を集計し、便を組み替える' });
    expect(parseStage4Intent('実施事項「配送ルートの見直し」の成果物を「配送ルート比較表」にして'))
      .toEqual({ kind: 'action-field', actionHint: '配送ルートの見直し', field: 'deliverable', value: '配送ルート比較表' });
    expect(parseStage4Intent('実施事項「配送ルートの見直し」の完了条件を「実施記録で配送コストが基準内と確認できる」に変更して'))
      .toEqual({ kind: 'action-field', actionHint: '配送ルートの見直し', field: 'exit', value: '実施記録で配送コストが基準内と確認できる' });
    expect(parseStage4Intent('担当を誰にすべきか相談したい')).toBeNull();
  });

  it('KPI目標値の明示変更を解析し、相談文は操作にしない', () => {
    expect(parseStage4Intent('KPI「顧客継続率」の目標を25％に変更して'))
      .toEqual({ kind: 'kpi-target', kpiHint: '顧客継続率', target: '25%' });
    expect(parseStage4Intent('顧客継続率の目標値を何％にすべきか相談したい')).toBeNull();
    expect(parseStage4Intent('KPI「顧客継続率」の目標を-5％に変更して')).toBeNull();
  });

  it('「このKPI」の目標変更は、名前を空の指定として解析し、「変えて」も受ける', () => {
    expect(parseStage4Intent('このKPIの目標を10件に変えて'))
      .toEqual({ kind: 'kpi-target', kpiHint: '', target: '10件' });
    expect(parseStage4Intent('KPI「顧客継続率」の目標を25％に変えて'))
      .toEqual({ kind: 'kpi-target', kpiHint: '顧客継続率', target: '25%' });
    expect(parseStage4Intent('このKPIの目標を何件にすべきか相談したい')).toBeNull();
  });

  it('名前を指定したKPIの判定時期・担当の変更を解析する', () => {
    expect(parseStage4Intent('KPI「顧客継続率」の判定時期を「来年3月末」に変更して'))
      .toEqual({ kind: 'kpi-field', kpiHint: '顧客継続率', field: 'due', value: '来年3月末' });
    expect(parseStage4Intent('指標「月間受注数」の担当を「営業部」に変更して'))
      .toEqual({ kind: 'kpi-field', kpiHint: '月間受注数', field: 'owner', value: '営業部' });
    expect(parseStage4Intent('顧客継続率の担当は誰がよい？')).toBeNull();
  });
});

describe('parseStage4Intent：日付のない期限変更と相談', () => {
  it('日付がない期限変更は、対象を確かめるために due として読む', () => {
    expect(parseStage4Intent('どちらかの期限を変えて')).toEqual({ kind: 'due', actionHint: 'どちらか', dueText: '' });
  });
  it('計画と関係のない期限の変更は、計画の指示として読まない', () => {
    expect(parseStage4Intent('取引先の支払い期限を変えて')).toBeNull();
    expect(parseStage4Intent('融資の返済期限を変更して')).toBeNull();
  });
  it('期限の相談は、変更の指示として読まない', () => {
    expect(parseStage4Intent('期限を延ばした方がいい？')).toBeNull();
  });
});

describe('parseStage4Intent：採用', () => {
  it.each([['この計画を採用して', 'adopt'], ['実行計画書を採用してください', 'adopt'], ['計画の採用は見送りたい', null], ['採用して', null]])('「%s」は %s', (text, kind) => {
    expect(parseStage4Intent(text)?.kind ?? null).toBe(kind);
  });
});

describe('dueYmFrom', () => {
  const now = new Date(2026, 10, 25);
  it('来年・今年・年を明示した期限を YYYY-MM にする', () => {
    expect(dueYmFrom('来年3月末', now)).toBe('2027-03');
    expect(dueYmFrom('今年12月', now)).toBe('2026-12');
    expect(dueYmFrom('2028年1月末', now)).toBe('2028-01');
  });

  it('読めない期限は null', () => {
    expect(dueYmFrom('そのうち', now)).toBeNull();
    expect(dueYmFrom('13月', now)).toBeNull();
  });
});

describe('goalAfter', () => {
  it('既存の目的を消さず、追加する文を続ける', () => {
    expect(goalAfter('新聞を届ける。', '地域顧客の利便性向上')).toBe('新聞を届ける、地域顧客の利便性向上。');
    expect(goalAfter('', '地域顧客の利便性向上')).toBe('地域顧客の利便性向上。');
  });
});

describe('matchAction', () => {
  const actions = [
    { order: 1, title: '配送ルートを見直す' },
    { order: 2, title: '購読者への案内を出す' },
  ];

  it('指示の語句で1つに決まれば、その実施事項', () => {
    expect(matchAction(actions, '配送ルートの見直し')).toEqual(actions[0]);
  });

  it('語句で決まらず実施事項が複数なら、確認が必要', () => {
    expect(matchAction(actions, 'まったく別の話')).toEqual({ ambiguous: ['1. 配送ルートを見直す', '2. 購読者への案内を出す'] });
  });

  it('実施事項が1つだけなら、それを対象にする', () => {
    expect(matchAction([actions[0]], '')).toEqual(actions[0]);
  });

  it('実施事項が1つでも、指示の語句が一致しなければ確認する（別の項目を黙って変えない）', () => {
    expect(matchAction([actions[0]], 'まったく別の話')).toEqual({ ambiguous: ['1. 配送ルートを見直す'] });
  });

  it('実施事項が無ければ null', () => {
    expect(matchAction([], '配送')).toBeNull();
  });
});

describe('monthOnlyClarifyOf', () => {
  it('日付（日）を含む期限は、黙って月に丸めず、月で確認する', () => {
    const msg = 'この計画は月単位です。2027年3月に変更しますか？変更する場合は、「2027年3月に変えて」と指示してください。';
    expect(monthOnlyClarifyOf('3月15日', '2027-03')).toBe(msg);
    expect(monthOnlyClarifyOf('来年３月１５日', '2027-03')).toBe(msg);
    expect(monthOnlyClarifyOf('来年3月上旬', '2027-03')).not.toBeNull();
    expect(monthOnlyClarifyOf('来年3月中旬', '2027-03')).not.toBeNull();
    expect(monthOnlyClarifyOf('来年3月15', '2027-03')).not.toBeNull();
  });

  it('年月だけの期限は、確認しない', () => {
    expect(monthOnlyClarifyOf('来年3月末', '2027-03')).toBeNull();
    expect(monthOnlyClarifyOf('来年3月', '2027-03')).toBeNull();
  });
});

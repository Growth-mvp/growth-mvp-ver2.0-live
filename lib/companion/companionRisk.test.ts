import {
  MAX_FACTS,
  PLAN_GAP_RATIO,
  RISK_GUARD,
  buildRiskPrompt,
  dueEndOf,
  detectRiskFacts,
  executionFactsOf,
  isSeriousRisk,
  renderRiskFacts,
  type RiskInput,
} from './companionRisk';

const NOW = new Date(2026, 10, 19, 10, 0, 0);
const OLD = new Date(2026, 8, 1, 10, 0, 0).toISOString();
const RECENT = new Date(2026, 10, 10, 10, 0, 0).toISOString();

const EMPTY: RiskInput = { now: NOW, cash: [], targets: [], planGaps: [], krs: [], actions: [] };

describe('経営点検：事実の判定（プログラムで決める）', () => {
  it('入力が何もなければ、事実は無い（AIを呼ぶ理由がない）', () => {
    expect(detectRiskFacts(EMPTY)).toEqual([]);
  });

  it('資金不足は、不足がある年度だけ事実にし、前提を添える', () => {
    const facts = detectRiskFacts({
      ...EMPTY,
      cash: [
        { year: 2027, shortfallYen: 3_000_000, premise: '追加借入なしの前提' },
        { year: 2028, shortfallYen: 0, premise: '追加借入なしの前提' },
        { year: 2029, shortfallYen: null, premise: '追加借入なしの前提' },
      ],
    });
    expect(facts).toHaveLength(1);
    expect(facts[0].category).toBe('CASH');
    expect(facts[0].text).toContain('2027年度');
    expect(facts[0].text).toContain('3,000,000円');
    expect(facts[0].text).toContain('下回る見込み');
    expect(facts[0].text).toContain('追加借入なしの前提');
  });

  it('経営目標の不足は、不足がある時だけ事実にする（超過や未算定は出さない）', () => {
    const facts = detectRiskFacts({
      ...EMPTY,
      targets: [
        { metric: '売上', source: 'STAGE2', fiscalYear: 2028, gapYen: 500_000 },
        { metric: '営業利益', source: 'STAGE2', fiscalYear: 2028, gapYen: -100_000 },
        { metric: '営業利益', source: 'STAGE2', fiscalYear: null, gapYen: null },
      ],
    });
    expect(facts.map((f) => f.category)).toEqual(['TARGET']);
    expect(facts[0].text).toBe('2028年度の売上：STAGE2の業績目標に対して 500,000円 不足（施策反映後の見通し）');
  });

  it('STAGE6の経営目標の不足は、出所をSTAGE6と明記する', () => {
    const facts = detectRiskFacts({
      ...EMPTY,
      targets: [{ metric: '営業利益', source: 'STAGE6', fiscalYear: 2027, gapYen: 18_000_000 }],
    });
    expect(facts[0].text).toBe('2027年度の営業利益：STAGE6の経営目標に対して 18,000,000円 不足（施策反映後の見通し）');
  });

  it('売上効果が計画の8割を下回り、かつ照合が完了した時だけ、計画との乖離を事実にする', () => {
    const base = { label: '新規販路', where: '営業部 / A社開拓', fiscalYear: 2027, planYen: 10_000_000 };
    const facts = detectRiskFacts({
      ...EMPTY,
      planGaps: [
        { ...base, actualYen: 5_000_000, complete: true },
        { ...base, actualYen: 9_000_000, complete: true },
        { ...base, actualYen: 1_000_000, complete: false },
        { ...base, actualYen: null, complete: true },
      ],
    });
    expect(PLAN_GAP_RATIO).toBe(0.2);
    expect(facts).toHaveLength(1);
    expect(facts[0].text).toContain('計画比 50%');
    expect(facts[0].text).toContain('「新規販路」');
  });

  it('期限を過ぎたKRの実績が未登録なのは、未達の事実にしない（実行の件数として別に数える）', () => {
    const krs = [
      { label: '受注件数', where: '営業部', kind: 'ACQ', unit: '件', due: '2026-10' },
      { label: '受注件数', where: '営業部', kind: 'ACQ', unit: '件', due: '2026-12' },
    ];
    expect(detectRiskFacts({ ...EMPTY, krs })).toHaveLength(0);
    expect(executionFactsOf({ ...EMPTY, krs }).krUnregistered).toBe(1);
  });

  it('期限を過ぎて実績が目標に届かないKRは、未達の事実にする', () => {
    const krs = [{ label: '受注件数', where: '営業部', kind: 'ACQ', unit: '件', due: '2026-10', target: 10, actual: 6 }];
    const facts = detectRiskFacts({ ...EMPTY, krs });
    expect(facts.map((f) => f.category)).toEqual(['KR_OVERDUE']);
    expect(executionFactsOf({ ...EMPTY, krs }).krMissed).toBe(1);
  });

  it('実行の件数：達成・停滞・計画との差を数え、未登録や未算定は問題として数えない', () => {
    const input = {
      ...EMPTY,
      krs: [
        { label: 'A', where: '営業部', kind: 'ACQ', unit: '件', due: '2026-10', target: 10, actual: 12 },
        { label: 'B', where: '営業部', kind: 'ACQ', unit: '件', due: '2026-10' },
        { label: 'C', where: '営業部', kind: 'ACQ', unit: '件', due: '2026-12', target: 10 },
      ],
      actions: [{ where: '施策X', inProgress: true, updatedAt: '2026-01-01T00:00:00Z' }],
      planGaps: [{ label: 'P', where: '営業部', fiscalYear: 2025, planYen: 1000, actualYen: null, complete: true }],
    };
    expect(executionFactsOf(input)).toEqual({
      cashShortfalls: 0,
      targetGaps: 0,
      krMissed: 0,
      krUnregistered: 1,
      krAchieved: 1,
      stalledActions: 1,
      planGaps: 0,
    });
  });

  it('期限を過ぎたKRは、目標に届かない時だけ事実にする（低い方が良い指標は逆向きに判定する）', () => {
    const facts = detectRiskFacts({
      ...EMPTY,
      krs: [
        { label: '売上成長', where: '営業部', kind: 'REVENUE', unit: '%', due: '2026-09-30', target: 0.1, actual: 0.05 },
        { label: '売上成長2', where: '営業部', kind: 'REVENUE', unit: '%', due: '2026-09-30', target: 0.1, actual: 0.12 },
        { label: '解約率', where: '営業部', kind: 'CHURN', unit: '%', due: '2026-09-30', target: 0.02, actual: 0.03 },
        { label: '解約率2', where: '営業部', kind: 'CHURN', unit: '%', due: '2026-09-30', target: 0.02, actual: 0.01 },
      ],
    });
    expect(facts).toHaveLength(2);
    expect(facts[0].text).toContain('実績 5% が目標 10%');
    expect(facts[1].text).toContain('実績 3% が目標 2%');
  });

  it('進行中のまま30日以上更新がない実施事項だけを、停滞として事実にする', () => {
    const facts = detectRiskFacts({
      ...EMPTY,
      actions: [
        { where: '営業部 / A', inProgress: true, updatedAt: OLD },
        { where: '営業部 / B', inProgress: true, updatedAt: RECENT },
        { where: '営業部 / C', inProgress: false, updatedAt: OLD },
        { where: '営業部 / D', inProgress: true, updatedAt: '' },
      ],
    });
    expect(facts).toHaveLength(1);
    expect(facts[0].category).toBe('ACTION_STALLED');
    expect(facts[0].text).toContain('1件');
    expect(facts[0].text).toContain('営業部 / A');
    expect(facts[0].text).not.toContain('営業部 / B');
  });

  it('事実は上限件数までに絞る（AIに渡す量を抑える）', () => {
    const krs = Array.from({ length: 12 }, (_, i) => ({ label: `KR${i}`, where: '営業部', kind: 'ACQ', unit: '件', due: '2026-01', target: 10, actual: 1 }));
    expect(detectRiskFacts({ ...EMPTY, krs })).toHaveLength(MAX_FACTS);
  });
});

describe('経営点検：重大なリスクの判定', () => {
  it('資金不足と目標未達は重大、それ以外の事実は重大でない', () => {
    const cash = detectRiskFacts({ ...EMPTY, cash: [{ year: 2027, shortfallYen: 1, premise: 'p' }] });
    const target = detectRiskFacts({ ...EMPTY, targets: [{ metric: '売上', source: 'STAGE2', fiscalYear: 2027, gapYen: 1 }] });
    const stalled = detectRiskFacts({ ...EMPTY, actions: [{ where: 'A', inProgress: true, updatedAt: OLD }] });
    expect(isSeriousRisk(cash)).toBe(true);
    expect(isSeriousRisk(target)).toBe(true);
    expect(isSeriousRisk(stalled)).toBe(false);
    expect(isSeriousRisk([])).toBe(false);
  });
});

describe('経営点検：期限と指紋', () => {
  it('期限の月は、その月の末日の終わりまで有効とする', () => {
    expect(dueEndOf('2026-11')?.getDate()).toBe(30);
    expect(dueEndOf('2026-11-19')?.getHours()).toBe(23);
    expect(dueEndOf('来年')).toBeNull();
  });

});

describe('経営点検：AIへの依頼（事実だけを渡し、仮説と候補に分けさせる）', () => {
  it('依頼文は事実を含み、規則は仮説と見直しの候補を区別させる', () => {
    const lines = renderRiskFacts([{ category: 'CASH', text: '2027年度：不足' }]);
    expect(lines).toEqual(['- 2027年度：不足']);
    const prompt = buildRiskPrompt(lines);
    expect(prompt).toContain('事実：');
    expect(prompt).toContain('- 2027年度：不足');
    expect(RISK_GUARD).toContain('「仮説」として考える');
    expect(RISK_GUARD).toContain('見直しの候補');
    expect(RISK_GUARD).toContain('画面の操作手順は書かない');
    expect(RISK_GUARD).toContain('「未登録」と決めつけない');
    expect(RISK_GUARD).not.toContain('未登録のため判断できない');
  });
});

describe('経営点検：判断材料の状態（未登録・未算定・取得失敗・判断材料不足を区別する）', () => {
  it('依頼の規則は、事実にない項目を未登録と断定させない', () => {
    expect(RISK_GUARD).toContain('この点検では判断していない');
  });
});

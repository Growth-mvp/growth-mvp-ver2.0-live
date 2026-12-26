import { runDocumentChecks } from './documentChecks';
import type { CompanyTarget, MidtermStrategy, StoryChapter } from '@/types/strategy';

const chapters = (body: string): StoryChapter[] => [
  { title: '第1章', body: '' },
  { title: '第2章', body: '' },
  { title: '第3章', body },
  { title: '第4章', body: '' },
];

const targets: CompanyTarget[] = [
  { id: 'rev', label: '売上', unit: '百万円', base: 12000, dueYear: 2030 } as CompanyTarget,
  { id: 'op', label: '営業利益', unit: '百万円', base: 50, dueYear: 2030 } as CompanyTarget,
];

const completeMidterm: MidtermStrategy = {
  targetVisionForMidterm: '専門企業',
  priorityStrategicThemes: ['テーマ'],
  companyWideDecisionCriteria: ['基準'],
  deploymentPrinciplesForUnits: ['展開'],
};

describe('runDocumentChecks：業績目標の不一致', () => {
  it('本文の売上・営業利益が登録目標と一致すれば問題を出さない', () => {
    const issues = runDocumentChecks({
      chapters: chapters('2030年度の売上120億円、営業利益0.5億円を目指す。'),
      conclusion: '',
      midtermStrategy: completeMidterm,
      companyTargets: targets,
    });
    expect(issues.filter((i) => i.kind === 'target_mismatch')).toEqual([]);
  });

  it('売上130億円・営業利益5億円は、登録目標（120億円・0.5億円）との不一致として検出する', () => {
    const issues = runDocumentChecks({
      chapters: chapters('2030年度の売上130億円、営業利益5億円を実現する。'),
      conclusion: '',
      midtermStrategy: completeMidterm,
      companyTargets: targets,
    });
    const mismatches = issues.filter((i) => i.kind === 'target_mismatch');
    expect(mismatches.map((i) => (i.kind === 'target_mismatch' ? i.metric : ''))).toEqual(['売上', '営業利益']);
    const revenue = mismatches[0];
    expect(revenue.kind === 'target_mismatch' && revenue.targetText).toBe('12,000 百万円（2030年度）');
  });

  it('結論に書かれた数値も検査し、営業利益率など別指標は対象にしない', () => {
    const issues = runDocumentChecks({
      chapters: chapters('営業利益率は8%を目指す。'),
      conclusion: '2030年度の売上130億円を実現する。',
      midtermStrategy: completeMidterm,
      companyTargets: targets,
    });
    const mismatches = issues.filter((i) => i.kind === 'target_mismatch');
    expect(mismatches.length).toBe(1);
    expect(mismatches[0].kind === 'target_mismatch' && mismatches[0].metric).toBe('売上');
  });

  it('登録目標が無い場合は、本文の数値を正しいとも誤りとも判定しない', () => {
    const issues = runDocumentChecks({
      chapters: chapters('売上130億円を目指す。'),
      conclusion: '',
      midtermStrategy: completeMidterm,
      companyTargets: [],
    });
    expect(issues.filter((i) => i.kind === 'target_mismatch')).toEqual([]);
  });
});

describe('runDocumentChecks：内部用語と中計の不足', () => {
  it('本文に内部の工程名（STAGE3など）があれば検出する', () => {
    const issues = runDocumentChecks({
      chapters: chapters('STAGE3では事業別の役割を定義する。'),
      conclusion: '',
      midtermStrategy: completeMidterm,
    });
    const internal = issues.find((i) => i.kind === 'internal_term');
    expect(internal && internal.kind === 'internal_term' && internal.snippets.length).toBe(1);
  });

  it('中計が無い場合は中計未生成として知らせ、空欄の項目は個別に出さない', () => {
    const issues = runDocumentChecks({ chapters: chapters('本文'), conclusion: '' });
    expect(issues).toEqual([{ kind: 'midterm_missing' }]);
  });

  it('中計があっても、重点テーマ・判断基準・展開方針が空なら不足として知らせる', () => {
    const issues = runDocumentChecks({
      chapters: chapters('本文'),
      conclusion: '',
      midtermStrategy: { targetVisionForMidterm: '専門企業', priorityStrategicThemes: [] },
    });
    expect(issues.filter((i) => i.kind === 'field_missing').map((i) => (i.kind === 'field_missing' ? i.label : ''))).toEqual([
      '重点戦略テーマ',
      '全社共通の判断基準',
      '部門・社員への展開方針',
    ]);
  });
});

describe('runDocumentChecks：年度と指標の区別', () => {
  const run = (text: string) =>
    runDocumentChecks({ chapters: chapters(text), conclusion: '', midtermStrategy: completeMidterm, companyTargets: targets });
  const mismatchCount = (text: string) => run(text).filter((i) => i.kind === 'target_mismatch').length;

  it('過去の実績（3月期・前期・実績）の売上は登録目標と比べない', () => {
    expect(mismatchCount('2026年3月期の売上130億円と営業利益5億円から出発する。')).toBe(0);
    expect(mismatchCount('前期実績の売上130億円を基礎とする。')).toBe(0);
  });

  it('登録目標の年度と異なる年度の数値は比べない', () => {
    expect(mismatchCount('2028年度の売上130億円を目指す。')).toBe(0);
  });

  it('登録目標と同じ年度の数値は比べる', () => {
    expect(mismatchCount('2030年度の売上130億円を目指す。')).toBe(1);
  });

  it('同じ文の中の実績年度（2025年度）の営業利益は、2030年度の目標と比べない', () => {
    expect(mismatchCount('2025年度の売上160百万円、営業利益1.5百万円から、2030年度に売上120億円を目指す。')).toBe(0);
  });

  it('同じ年度の目標と矛盾する営業利益は、年度が「、」で区切られていても検出する', () => {
    expect(mismatchCount('2030年度の売上120億円、営業利益1.5百万円を目指す。')).toBe(1);
  });

  it('不一致の目標表示に年度を含める', () => {
    const issue = run('2030年度の売上130億円を目指す。').find((i) => i.kind === 'target_mismatch');
    expect(issue && issue.kind === 'target_mismatch' && issue.targetText).toBe('12,000 百万円（2030年度）');
  });
});

describe('実績・試算と全社目標が混在する戦略書', () => {
  const check = (body: string) => runDocumentChecks({
    chapters: chapters(body), conclusion: '',
    companyTargets: targets.map(t => ({ ...t, dueYear: 2029, base: t.label === '売上' ? 12000 : 200 })),
  }).filter(i => i.kind === 'target_mismatch');

  it('指示書の数値と単位換算を含む抜粋相当', () => {
    expect(check('2026年度の全社売上は11,442.246百万円、営業損失307.863百万円。' +
      '同年度の金属缶製造販売事業の売上11,278.329百万円、営業損失391.504百万円。' +
      '2029年度の全社売上目標12,000百万円、営業利益目標200百万円。' +
      '営業利益の改善額507.863百万円が必要。増収分に必要な営業利益率は91.1％との試算。' +
      '全社で売上120億円、営業利益2億円を目指す。')).toEqual([]);
  });
  it.each([
    '金属缶事業の売上目標は115億円、営業利益目標は1億円。',
    '売上11,278.329百万円。営業利益率8%を目標とする。',
    '2029年度の売上予測は110億円。営業利益1億円を見込む。',
    '売上目標達成には営業利益の改善額507.863百万円が必要。',
    '2026年度の売上11,442.246百万円から2029年度の売上120億円を目指す。',
    '売上11,278.329百万円、売上120億円を目指す。',
    '売上目標120億円に対し、営業利益は1億円の見込み。',
    '売上目標12,000.000百万円、営業利益目標2億円。',
  ])('比較しないか一致する %s', text => expect(check(text)).toEqual([]));
  it.each([
    ['売上目標は11,278.329百万円。', 1],
    ['金属缶事業の売上目標は115億円、全社売上目標は118億円。', 1],
    ['2029年度の目標は売上119億円、営業利益1億円。', 2],
    ['全社の売上119億円、営業利益1億円を目指す。', 2],
    ['2026年度の売上110億円から、2029年度に売上125億円を目指す。', 1],
  ])('真の不一致 %s', (text, count) => expect(check(text)).toHaveLength(count));
});

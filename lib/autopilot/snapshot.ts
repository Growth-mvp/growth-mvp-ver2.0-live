import 'server-only';
import { createHash } from 'node:crypto';
import { normalizeStrategyData } from '@/utils/supabase/normalize';
import { computeStage1ValueAnalysis, readOperatingIncome } from '@/utils/valueAnalysis';
import { MAX_DEPARTMENTS, snapshotSchema, stage1IssueSchema, type Snapshot } from './schema';

export function currentMonthInJapan(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit',
  }).format(now);
}

function textOf(value: unknown, max = 2400): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toMillions(value: unknown): number | null {
  const yen = finite(value);
  return yen === null ? null : yen / 1_000_000;
}

const amount = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 3 });

function financialIssue(segments: NonNullable<Snapshot['registeredSegmentActuals']>, actuals: Snapshot['actuals']) {
  const complete = segments.filter(({ operatingIncomeMJPY, revenueMJPY }) => operatingIncomeMJPY !== null && revenueMJPY !== null);

  const losses = complete.filter(({ operatingIncomeMJPY }) => operatingIncomeMJPY !== null && operatingIncomeMJPY < 0)
    .sort((a, b) => (a.operatingIncomeMJPY ?? 0) - (b.operatingIncomeMJPY ?? 0));
  const largest = complete.filter(({ revenueMJPY }) => revenueMJPY !== null && revenueMJPY > 0)
    .sort((a, b) => (b.revenueMJPY ?? 0) - (a.revenueMJPY ?? 0))[0];
  const segment = losses[0] ?? largest;
  if (!segment || segment.operatingIncomeMJPY === null || segment.revenueMJPY === null) {
    const actual = actuals.find(({ operatingIncomeMJPY, revenueMJPY }) => operatingIncomeMJPY !== null || revenueMJPY !== null);
    if (!actual) return undefined;
    const { year, revenueMJPY, operatingIncomeMJPY } = actual;
    const loss = operatingIncomeMJPY !== null && operatingIncomeMJPY < 0;
    const margin = revenueMJPY !== null && revenueMJPY > 0 && operatingIncomeMJPY !== null
      ? `営業利益率${(operatingIncomeMJPY / revenueMJPY * 100).toFixed(1)}％` : '';
    const facts = [
      revenueMJPY !== null ? `売上高${amount.format(revenueMJPY)}百万円` : '',
      operatingIncomeMJPY !== null ? `${loss ? '営業損失' : '営業利益'}${amount.format(Math.abs(operatingIncomeMJPY))}百万円` : '',
      margin,
    ].filter(Boolean).join('、');
    const focus = loss ? '営業赤字の要因と改善余地' : operatingIncomeMJPY === null ? '売上を支える要因と採算' : '全社の収益性と改善余地';
    return stage1IssueSchema.parse({
      title: `${focus}を確認`,
      description: `${year}年決算の全社登録実績は${facts}。事業別の売上と採算、価格・数量・費用の内訳を確認し、${focus}を見極める。`,
      scope: 'company',
      linkedMetrics: margin ? ['operatingMargin'] : [],
    });
  }

  const { name, year, operatingIncomeMJPY, revenueMJPY } = segment;
  const loss = operatingIncomeMJPY < 0;
  const result = loss ? '赤字の要因と改善余地を確認' : '収益を支える要因と持続性を確認';
  const margin = revenueMJPY > 0 ? `、売上高に対する営業利益率は${(operatingIncomeMJPY / revenueMJPY * 100).toFixed(1)}％` : '';
  return stage1IssueSchema.parse({
    title: `${name.slice(0, 150)}の${result}`,
    description: `${year}年決算の登録実績は売上高${amount.format(revenueMJPY)}百万円、${loss ? '営業損失' : '営業利益'}${amount.format(Math.abs(operatingIncomeMJPY))}百万円${margin}。製品別採算や費用の内訳を確認し、${loss ? '赤字の要因と改善余地' : '利益を支える要因とその持続性'}を見極める。`,
    scope: 'business',
    segmentName: name,
    linkedMetrics: revenueMJPY > 0 ? ['operatingMargin'] : [],
  });
}

export function makeSnapshot(row: Record<string, unknown>, asOfMonth: string) {
  const normalized = normalizeStrategyData({
    ...row,
    companyName: row.company_name,
    businessContent: row.business_content,
    customerSegment: row.customer_segment,
    ceoIntent: row.ceo_intent,
    stage1Issues: row.stage1_issues,
    financePL: row.finance_pl,
    csvFinanceData: row.csv_finance_data,
    pbrManual: row.pbr_manual,
  });

  const { company } = computeStage1ValueAnalysis(normalized);
  const actuals = [...(normalized.financePL?.length ? normalized.financePL : normalized.financeSummary ?? [])]
    .sort((a, b) => b.year - a.year)
    .flatMap((entry) => {
      const revenueMJPY = toMillions(entry.revenue);
      const operatingIncomeMJPY = toMillions(readOperatingIncome(entry));
      const year = Number(entry.year);
      return Number.isInteger(year) && (revenueMJPY !== null || operatingIncomeMJPY !== null)
        ? [{ year, revenueMJPY, operatingIncomeMJPY }]
        : [];
    })
    .slice(0, 10);
  const departments = (normalized.departments ?? []).flatMap((dept, index) => {
    const name = textOf(dept.name, 180);
    return name ? [{
      id: `department-${index + 1}`,
      name,
      basis: 'registered' as const,
      mission: textOf(dept.mission),
      existingProjects: (dept.projects ?? [])
        .filter((project) => !project.lifecycle)
        .map((project) => textOf(project.title, 180)).filter(Boolean).slice(0, 20),
    }] : [];
  });

  if (departments.length > MAX_DEPARTMENTS) {
    return { ok: false as const, reason: 'department_limit' as const };
  }

  const segments = (normalized.businessSegments ?? []).map((segment) => textOf(segment.name, 180)).filter(Boolean);
  const fiscalYear = actuals[0]?.year;
  const registeredSegmentActuals: NonNullable<Snapshot['registeredSegmentActuals']> = [];
  let needsSegmentData = !segments.length;
  for (const segment of (normalized.businessSegments ?? []).filter((item) => textOf(item.name, 180)).slice(0, 24)) {
    const name = textOf(segment.name, 180);
    const summary = textOf(segment.summary);
    const pl = normalized.segmentPL?.[name]?.find(({ year }) => year === fiscalYear);
    const bs = normalized.segmentBS?.[name]?.find(({ year }) => year === fiscalYear);
    const revenueMJPY = toMillions(pl?.revenue);
    const operatingIncomeMJPY = toMillions(readOperatingIncome(pl));
    const totalAssetsMJPY = toMillions(bs?.totalAssets);
    if (!summary || revenueMJPY === null || operatingIncomeMJPY === null || totalAssetsMJPY === null || totalAssetsMJPY <= 0) {
      needsSegmentData = true;
    }
    if (row.is_listed === true && finite(pl?.depreciation) === null) needsSegmentData = true;
    if (fiscalYear) registeredSegmentActuals.push({ name, summary, year: fiscalYear, revenueMJPY, operatingIncomeMJPY, totalAssetsMJPY });
  }
  const rawTargets = Array.isArray(row.company_targets) ? row.company_targets : [];
  const targets = rawTargets.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return [];
    const { label, base, unit, dueYear } = entry as Record<string, unknown>;
    const value = finite(base);
    if (value === null || !textOf(label) || !textOf(unit)) return [];
    return [{ label: textOf(label, 180), value, unit: textOf(unit, 180), year: Number.isInteger(dueYear) ? Number(dueYear) : null }];
  }).slice(0, 20);

  const missing = [
    !actuals.length && '損益の登録実績がありません。',
    actuals.length > 0 && actuals[0].revenueMJPY === null && '直近年度の売上高が未登録です。',
    actuals.length > 0 && actuals[0].operatingIncomeMJPY === null && '直近年度の営業利益が未登録です。',
    !departments.length && '部門情報が未登録です。全社を仮の担当範囲とします。',
    !targets.length && '数値目標が未登録です。',
    !textOf(normalized.businessContent) && '事業内容が未登録です。',
    registeredSegmentActuals.some(({ summary }) => !summary) && '事業別の概要に未取得の項目があります。',
    segments.length > 0 && segments.some((name) => {
      const pl = normalized.segmentPL?.[name]?.find(({ year }) => year === fiscalYear);
      const bs = normalized.segmentBS?.[name]?.find(({ year }) => year === fiscalYear);
      return pl?.revenue == null || readOperatingIncome(pl) == null || bs?.totalAssets == null;
    }) && '事業別の売上高・営業利益・総資産の一部は未開示または未取得です。',
    !segments.length && '事業セグメントを確認できないため、全社単位で案を作成します。',
  ].filter((item): item is string => typeof item === 'string');

  const registeredIssues = (normalized.stage1Issues ?? []).flatMap((issue) => {
    if (!issue || typeof issue !== 'object') return [];
    const parsed = stage1IssueSchema.safeParse({
      title: textOf(issue.title, 180),
      description: textOf(issue.description),
      scope: issue.scope,
      linkedMetrics: Array.isArray(issue.linkedMetrics)
        ? issue.linkedMetrics.map((metric) => textOf(metric, 180)).filter(Boolean).slice(0, 12) : [],
      segmentName: 'segmentName' in issue ? textOf(issue.segmentName, 180) || undefined : undefined,
    });
    return parsed.success ? [parsed.data] : [];
  }).slice(0, 20);
  const suggestedFinancialIssue = registeredIssues.length ? undefined : financialIssue(registeredSegmentActuals, actuals);
  const stage1Blockers = registeredIssues.length ? [] : [
    suggestedFinancialIssue ? '財務分析に基づく論点の登録' : '財務実績を入力するか、STAGE1で論点を登録してください。',
  ];
  const snapshot = snapshotSchema.safeParse({
    baseRevision: finite(row.revision) ?? undefined,
    needsPolicy: !normalized.mission?.trim() || !normalized.vision?.trim() || !normalized.value?.trim() || !normalized.ceoIntent?.trim(),
    needsFinanceData: actuals.length < 5 || actuals.slice(0,5).some(({year})=>{
      const pl=normalized.financePL?.find(r=>r.year===year);
      const bs=normalized.financeBS?.find(r=>r.year===year);
      return pl?.revenue==null || pl.operatingIncome==null || pl.netIncome==null || pl.depreciation==null ||
        bs?.totalAssets==null || bs.netAssets==null || bs.cash==null;
    }),
    needsSegmentData,
    stage1Blockers,
    suggestedFinancialIssue,
    registeredSegmentActuals,
    companyName: textOf(normalized.companyName, 180),
    revision: createHash('sha256').update(JSON.stringify(row)).digest('hex'),
    asOfMonth,
    industry: textOf(normalized.industry),
    business: textOf(normalized.businessContent),
    customerSegment: textOf(normalized.customerSegment),
    segments: segments.slice(0, 24),
    principles: {
      ...(normalized.thought ? {thought:textOf(normalized.thought)}:{}),
      mission: textOf(normalized.mission), vision: textOf(normalized.vision),
      values: textOf(normalized.value), ceoIntent: textOf(normalized.ceoIntent),
    },
    targets,
    departments: departments.length ? departments : [{
      id: 'company-wide', name: '全社', basis: 'proposed', mission: '', existingProjects: [],
    }],
    actuals,
    indicators: {
      operatingMarginPct: finite(company.operatingMarginPctLatest ?? company.operatingMarginRate),
      revenueCagrPct: finite(company.revenueCagrPct ?? company.revenueGrowthRate),
      roicPct: finite(company.roic),
    },
    registeredIssues,
    missing,
  });
  if (!snapshot.success) return { ok: false as const, reason: 'missing_company' as const };
  return { ok: true as const, snapshot: snapshot.data };
}

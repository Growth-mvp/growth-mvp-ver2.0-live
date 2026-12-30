/* 有価証券報告書（構造化データから抽出済み）を、承認できる候補に変換し、承認された項目だけの反映計画を作る。
 * 出典（書類ID・期末・連結区分・単位）を項目ごとに持つ。推測で補わない。 */
import type { ExtractedFacts } from './xbrlFacts';
import { candidateFromDocument, type CompanyProfileCandidate, type Consolidation, type EdinetDocument, type FieldCandidate, type SourceRef } from './companyCandidates';

export const PL_KEYS = ['revenue','operatingIncome','netIncome','grossProfit','cogs','sga','depreciation','interest','tax'] as const;
export const BS_KEYS = ['totalAssets','netAssets','cash','interestBearingDebt','ar','ap','inventory','fixedAssets','investedCapital','equity','nopat'] as const;
export type FinanceKey = typeof PL_KEYS[number] | typeof BS_KEYS[number];
export type FinanceYearCandidate = { year: number } & Partial<Record<FinanceKey, FieldCandidate<number>>>;
export type SegmentDetails = Pick<import('@/types/strategy').BusinessSegment, 'summary'|'mainProductsServices'|'keyCustomers'|'expansionScope'>;
export type FinanceTable = 'companyPL' | 'companyBS' | 'segmentPL' | 'segmentBS';
export type Evidence = { ref: string; raw: number; unit: string | null; consolidation: Consolidation; fetchedAt: string; requiresSourceReview?: boolean; reviewable?: boolean; reviewedByUser?: boolean };

/** 承認して反映できる候補の共通部分（EDINET・公開情報・資料のいずれからも作れる） */
export type ApplicableCandidate = {
  filer: { name: string; secCode: string | null; edinetCode: string | null };
  fiscalYear: number | null;
  profile: CompanyProfileCandidate;
  profileExtra: Partial<{
    location: FieldCandidate<string>;
    employees: FieldCandidate<number>;
    businessContent: FieldCandidate<string>;
    industry: FieldCandidate<string>;
  }>;
  policy?: import('./management').Policy;
  evidence?: Record<string, Evidence>;
  financeReview?: string[];
  segmentConflicts?: import('./segmentConflicts').SegmentConflict[];
  sources?: SourceRef[];
  finance: FinanceYearCandidate[];
  segments: SegmentsCandidate | null;
  /** 事業部別BS（事業の名称ごと）。資料に事業部別の貸借がある時だけ */
  segmentBS?: SegmentBSCandidate[];
  issues: string[];
};

export type FilingCandidate = ApplicableCandidate & {
  docId: string;
  docTypeCode: string | null;
  periodEnd: string | null;
  amendedFromDocId: string | null;
  reports: ReportRef[];
};

export type SegmentYearCandidate = Omit<import('@/types/strategy').FinancePLRow, 'revenue'> & { sales?: number };

/** 事業の名称と、最新期の売上・営業利益（円）。byYear は全期の値（事業別PLの反映に使う） */
export type SegmentItemCandidate = SegmentDetails & { proposed?: boolean; summaryKind?: '要約'; requiresSourceReview?: boolean; sourceRef?: string; name: string | null; memberCode: string; sales?: number; operatingIncome?: number; byYear?: SegmentYearCandidate[] };

export type SegmentsCandidate = {
  periodEnd: string | null;
  items: SegmentItemCandidate[];
  issues: string[];
};

/** 事業部別BSの項目（事業部への配賦に必要な項目。SegmentBSRowの項目と同じ） */
export const SEGMENT_BS_KEYS = ['totalAssets', 'investedCapital', 'ar', 'inventory', 'ap', 'fixedAssets', 'interestBearingDebt', 'equity'] as const;
export type SegmentBSKey = (typeof SEGMENT_BS_KEYS)[number];
export type SegmentBSYearCandidate = { year: number; totalAssets?: number } & Partial<Record<SegmentBSKey, number>>;
export type SegmentBSCandidate = { name: string; byYear: SegmentBSYearCandidate[] };

export type ReportRef = { docId: string; docTypeCode: string | null; periodEnd: string | null; amendedFromDocId: string | null };

export type ProfileKey = 'companyName' | 'ticker' | 'fiscalYearEnd' | 'isListed' | 'location' | 'employees' | 'businessContent' | 'industry';
export const PROFILE_KEYS: ProfileKey[] = ['companyName', 'ticker', 'fiscalYearEnd', 'isListed', 'location', 'employees', 'businessContent', 'industry'];
export const FINANCE_KEYS: FinanceKey[] = [...PL_KEYS, ...BS_KEYS];
/** 貸借対照表（時点）の項目。損益と違い、年度の行の BS 側（financeBS）に保存する */
export const BS_FINANCE_KEYS: FinanceKey[] = [...BS_KEYS];

export const PROFILE_LABEL: Record<ProfileKey, string> = {
  companyName: '会社名',
  ticker: '証券コード',
  fiscalYearEnd: '決算月',
  isListed: '上場区分',
  location: '所在地',
  employees: '従業員数',
  businessContent: '事業内容',
  industry: '業種',
};

export const FINANCE_LABEL: Record<FinanceKey, string> = {
  grossProfit:'売上総利益', cogs:'売上原価', sga:'販管費', depreciation:'減価償却費', interest:'支払利息', tax:'法人税等',
  ar:'売上債権', ap:'仕入債務', inventory:'棚卸資産', fixedAssets:'固定資産', investedCapital:'投下資本', equity:'株主資本', nopat:'NOPAT',
  revenue: '売上高',
  operatingIncome: '営業利益',
  netIncome: '親会社株主に帰属する当期純利益',
  totalAssets: '総資産',
  netAssets: '純資産',
  cash: '現預金',
  interestBearingDebt: '有利子負債',
};

export const BUSINESS_CONTENT_MAX = 2000;

export function buildFilingCandidate(args: {
  doc: EdinetDocument;
  facts: ExtractedFacts;
  fetchedAt: string;
  amendedFromDocId: string | null;
}): FilingCandidate {
  const { doc, facts, fetchedAt } = args;
  const profile = candidateFromDocument(doc, fetchedAt);
  const issues: string[] = [...facts.issues];
  if (args.amendedFromDocId) issues.push(`訂正報告書（${doc.docId}）の値を採用（元の有価証券報告書 ${args.amendedFromDocId} より後に提出）`);

  const source: Extract<SourceRef, { source: 'EDINET' }> = { source: 'EDINET', docId: doc.docId, docTypeCode: doc.docTypeCode, periodEnd: doc.periodEnd, fetchedAt };
  const consolidation: Consolidation = facts.consolidationConfirmed ? 'CONSOLIDATED' : 'UNKNOWN';
  const fy = facts.fiscalYear;

  if (facts.companyName && facts.filerNameDei && facts.companyName !== facts.filerNameDei) {
    issues.push('会社名の表記（表紙と書類情報）が一致しないため、確認が必要');
  }
  if (!facts.companyName && profile.fields.companyName === undefined) {
    issues.push('会社名が取得できませんでした（未入力のまま）');
  }

  const profileExtra: FilingCandidate['profileExtra'] = {};
  if (facts.address) profileExtra.location = { value: facts.address, source, fiscalYear: fy, consolidation: 'NOT_APPLICABLE' };
  if (facts.employees !== null) profileExtra.employees = { value: facts.employees, source, fiscalYear: fy, consolidation: 'UNKNOWN' };
  if (facts.businessText) {
    const text = Array.from(facts.businessText.replace(/^[^【]*【事業の内容】\s*/, '')).slice(0, BUSINESS_CONTENT_MAX).join('');
    profileExtra.businessContent = { value: text, source, fiscalYear: fy, consolidation: 'NOT_APPLICABLE' };
  }
  if (facts.exchange) issues.push(`上場市場：${facts.exchange}（利用者の入力欄に該当項目がないため、候補には含めない）`);
  issues.push('業種（東証33業種）は提出書類の構造化データに無いため、未入力のまま');
  issues.push('事業セグメントの名称と金額は、構造化データの値として取り出せていないため、未入力のまま');

  const finance = new Map<number, FinanceYearCandidate>();
  const pointOf = (year: number): FinanceYearCandidate => {
    let p = finance.get(year);
    if (!p) {
      p = { year };
      finance.set(year, p);
    }
    return p;
  };
  for (const r of [...facts.pl, ...facts.bs]) {
    const p = pointOf(r.year);
    for (const k of FINANCE_KEYS) {
      const v = (r as unknown as Record<string, number | undefined>)[k];
      if (v !== undefined) {
        const cand: FieldCandidate<number> = {
          value: v,
          source: { ...source, periodEnd: `${r.year}` },
          fiscalYear: r.year,
          consolidation,
        };
        (p as unknown as Record<string, FieldCandidate<number>>)[k] = cand;
      }
    }
  }

  return {
    filer: { name: doc.filerName, secCode: profile.fields.ticker?.value ?? null, edinetCode: doc.edinetCode },
    docId: doc.docId,
    docTypeCode: doc.docTypeCode,
    periodEnd: doc.periodEnd,
    fiscalYear: fy,
    amendedFromDocId: args.amendedFromDocId,
    profile,
    profileExtra,
    finance: [...finance.values()].sort((a, b) => a.year - b.year),
    segments: null,
    reports: [{ docId: doc.docId, docTypeCode: doc.docTypeCode, periodEnd: doc.periodEnd, amendedFromDocId: args.amendedFromDocId }],
    issues,
  };
}

export type CurrentFilingProfile = Record<ProfileKey, string | boolean | undefined>;
export type SegmentPatchItem = { name: string; memberCode: string; revenueMillion?: number; profitMillion?: number };
export type CurrentFinanceRow = { year: number } & Partial<Record<FinanceKey, number | null>>;

export type SegmentPLRowPatch = import('@/types/strategy').FinancePLRow;
export type SegmentPLPatch = Record<string, SegmentPLRowPatch[]>;
export type SegmentBSPatch = Record<string, Array<{ year: number } & Partial<Record<SegmentBSKey, number>>>>;

export type FilingApplyPlan = {
  segmentsPatch: SegmentPatchItem[] | null;
  segmentsSkipped: 'not_selected' | 'no_candidate' | 'already_filled' | null;
  segmentPlPatch: SegmentPLPatch | null;
  segmentBsPatch: SegmentBSPatch | null;
  profilePatch: Partial<Record<ProfileKey, string | boolean>>;
  profileApplied: ProfileKey[];
  profileSkipped: Array<{ key: ProfileKey; reason: 'already_filled' | 'no_candidate' }>;
  financeRows: CurrentFinanceRow[];
  financeApplied: Array<{ year: number; keys: FinanceKey[] }>;
  financeSkipped: Array<{ year: number; key: FinanceKey; reason: 'already_filled' | 'no_candidate' | 'same_value' }>;
};

export function hasFinanceValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validFinanceYear(year: number): boolean {
  return Number.isInteger(year) && year >= 1900 && year <= 2200;
}

export function financeEvidenceKey(table: FinanceTable, name: string | null, year: number, field: FinanceKey) {
  return JSON.stringify([table, name, year, field]);
}

/** 資料の保留フラグは表示、保存計画、AutoPilotのすべてで同じように扱う。 */
export function canApplyFinanceCell(
  candidate: ApplicableCandidate, table: FinanceTable, name: string | null, year: number, field: FinanceKey,
): boolean {
  if (!validFinanceYear(year)) return false;
  const cell = name === null ? candidate.finance.find((row) => row.year === year)?.[field] : undefined;
  if (cell && (!hasFinanceValue(cell.value) || cell.fiscalYear !== year || cell.source.source === 'WEB')) return false;
  if (cell?.source.source === 'EDINET') return true;
  const evidence = candidate.evidence?.[financeEvidenceKey(table, name, year, field)];
  if (!evidence) return cell?.source.source !== 'DOCUMENT';
  return ['円', '千円', '百万円'].includes(evidence.unit ?? '') &&
    (!evidence.requiresSourceReview || Boolean(evidence.reviewable && evidence.reviewedByUser));
}

export function profileCandidateValue(c: ApplicableCandidate, key: ProfileKey): string | boolean | number | undefined {
  const field = key in c.profile.fields
    ? c.profile.fields[key as keyof typeof c.profile.fields]
    : c.profileExtra[key as keyof typeof c.profileExtra];
  if (field?.requiresSourceReview) return undefined;
  const value = field?.value;
  if (key === 'employees') return hasFinanceValue(value) ? value : undefined;
  if (key === 'isListed') return typeof value === 'boolean' ? value : undefined;
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function financeTableOf(field: FinanceKey): 'companyPL' | 'companyBS' {
  return BS_FINANCE_KEYS.includes(field) ? 'companyBS' : 'companyPL';
}

/** 承認された項目だけを反映する。入力済みの項目は、上書きを選んだ時だけ変える。財務は年度ごとに判断する */
export function planFilingApply(args: {
  current: CurrentFilingProfile;
  currentFinance: CurrentFinanceRow[];
  candidate: ApplicableCandidate;
  selectedProfile: ProfileKey[];
  overwriteProfile: ProfileKey[];
  selectedYears: number[];
  overwriteYears: number[];
  selectedSegments?: boolean;
  overwriteSegments?: boolean;
  currentSegmentCount?: number;
  /** 登録中の事業別PL（事業の名称ごと）。年度の行を既存の値と比べるために使う */
  currentSegmentPL?: Record<string, Array<{ year: number } & Record<string, unknown>>>;
  /** 事業別PLを反映してよい事業の名称（登録中の事業と一致するものだけ） */
  segmentPlNames?: string[];
  /** 登録中の事業部別BS（事業の名称ごと） */
  currentSegmentBS?: Record<string, Array<{ year: number } & Record<string, unknown>>>;
  /** 事業部別BSを反映してよい事業の名称 */
  segmentBsNames?: string[];
}): FilingApplyPlan {
  const segmentsPlan = planSegments(args);
  const segmentPlPatch = planSegmentPL(args);
  const segmentBsPatch = planSegmentBS(args);
  const profilePatch: FilingApplyPlan['profilePatch'] = {};
  const profileApplied: ProfileKey[] = [];
  const profileSkipped: FilingApplyPlan['profileSkipped'] = [];
  for (const key of PROFILE_KEYS) {
    if (!args.selectedProfile.includes(key)) continue;
    const value = profileCandidateValue(args.candidate, key);
    if (value === undefined) {
      profileSkipped.push({ key, reason: 'no_candidate' });
      continue;
    }
    const existing = args.current[key];
    const filled = key === 'isListed' ? existing === true : typeof existing === 'string' && existing.trim() !== '';
    if (filled && !args.overwriteProfile.includes(key)) {
      profileSkipped.push({ key, reason: 'already_filled' });
      continue;
    }
    profilePatch[key] = key === 'employees' ? String(value) : (value as string | boolean);
    if (key === 'businessContent' && args.candidate.profileExtra.businessContent?.source.source === 'WEB' &&
        args.candidate.profileExtra.businessContent.source.contentKind === 'AI要約') {
      profilePatch[key] = '【AI要約】' + value;
    }
    profileApplied.push(key);
  }

  const rows = new Map<number, CurrentFinanceRow>();
  for (const r of args.currentFinance) rows.set(r.year, { ...r });
  const financeApplied: FilingApplyPlan['financeApplied'] = [];
  const financeSkipped: FilingApplyPlan['financeSkipped'] = [];
  for (const y of args.candidate.finance) {
    if (!args.selectedYears.includes(y.year)) continue;
    const row: CurrentFinanceRow = rows.get(y.year) ?? { year: y.year };
    const keys: FinanceKey[] = [];
    for (const k of FINANCE_KEYS) {
      const cand = y[k];
      if (!cand || !canApplyFinanceCell(args.candidate, financeTableOf(k), null, y.year, k)) {
        financeSkipped.push({ year: y.year, key: k, reason: 'no_candidate' });
        continue;
      }
      const existing = row[k];
      if (hasFinanceValue(existing)) {
        if (existing === cand.value) {
          financeSkipped.push({ year: y.year, key: k, reason: 'same_value' });
          continue;
        }
        if (!args.overwriteYears.includes(y.year)) {
          financeSkipped.push({ year: y.year, key: k, reason: 'already_filled' });
          continue;
        }
      }
      row[k] = cand.value;
      keys.push(k);
    }
    if (keys.length > 0) {
      rows.set(y.year, row);
      financeApplied.push({ year: y.year, keys });
    }
  }

  return {
    segmentsPatch: segmentsPlan.patch,
    segmentsSkipped: segmentsPlan.skipped,
    segmentPlPatch,
    segmentBsPatch,
    profilePatch,
    profileApplied,
    profileSkipped,
    financeRows: [...rows.values()].sort((a, b) => a.year - b.year),
    financeApplied,
    financeSkipped,
  };
}

type SegmentRowsItem = { name: string; byYear: Array<{ year: number; values: Record<string, number | undefined> }> };

/** 事業ごとの年度の行に、資料の値を入れる。空いている項目は入れ、違う値は上書きを選んだ年度だけ変える */
function planSegmentRows(args: {
  items: SegmentRowsItem[];
  current?: Record<string, Array<{ year: number } & Record<string, unknown>>>;
  names: string[];
  overwriteYears: number[];
}): Record<string, Array<{ year: number } & Record<string, unknown>>> | null {
  const patch: Record<string, Array<{ year: number } & Record<string, unknown>>> = {};
  for (const item of args.items) {
    if (item.name in Object.prototype || !args.names.includes(item.name)) continue;
    const rows = new Map<number, { year: number } & Record<string, unknown>>();
    for (const r of args.current?.[item.name] ?? []) rows.set(r.year, { ...r });
    let changed = false;
    for (const y of item.byYear) {
      const row = rows.get(y.year) ?? { year: y.year };
      let rowChanged = false;
      for (const [k, v] of Object.entries(y.values)) {
        if (!hasFinanceValue(v)) continue;
        const existing = row[k];
        if (hasFinanceValue(existing)) {
          if (existing === v) continue;
          if (!args.overwriteYears.includes(y.year)) continue;
        }
        row[k] = v;
        rowChanged = true;
      }
      if (rowChanged) {
        rows.set(y.year, row);
        changed = true;
      }
    }
    if (changed) patch[item.name] = [...rows.values()].sort((a, b) => a.year - b.year);
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/** 事業別PLの年度ごとの値（売上高・営業利益）を、登録中の行に反映する */
function planSegmentPL(args: {
  candidate: ApplicableCandidate;
  currentSegmentPL?: Record<string, Array<{ year: number } & Record<string, unknown>>>;
  segmentPlNames?: string[];
  overwriteYears: number[];
}): SegmentPLPatch | null {
  const items: SegmentRowsItem[] = (args.candidate.segments?.items ?? []).flatMap((i) =>
    i.name ? [{ name: i.name, byYear: (i.byYear ?? []).map((y) => ({ year: y.year, values: Object.fromEntries(PL_KEYS.map((k) => [k, canApplyFinanceCell(args.candidate, 'segmentPL', i.name, y.year, k) ? (k === 'revenue' ? y.sales : y[k]) : undefined])) })) }] : [],
  );
  return planSegmentRows({ items, current: args.currentSegmentPL, names: args.segmentPlNames ?? [], overwriteYears: args.overwriteYears }) as SegmentPLPatch | null;
}

/** 事業部別BSの年度ごとの値を、登録中の行に反映する */
function planSegmentBS(args: {
  candidate: ApplicableCandidate;
  currentSegmentBS?: Record<string, Array<{ year: number } & Record<string, unknown>>>;
  segmentBsNames?: string[];
  overwriteYears: number[];
}): SegmentBSPatch | null {
  const items: SegmentRowsItem[] = (args.candidate.segmentBS ?? []).map((s) => ({
    name: s.name,
    byYear: s.byYear.map((y) => ({ year: y.year, values: Object.fromEntries(SEGMENT_BS_KEYS.map((k) => [k, canApplyFinanceCell(args.candidate, 'segmentBS', s.name, y.year, k) ? y[k] : undefined])) })),
  }));
  return planSegmentRows({ items, current: args.currentSegmentBS, names: args.segmentBsNames ?? [], overwriteYears: args.overwriteYears }) as SegmentBSPatch | null;
}

/** セグメントは、名前が分かるものだけ反映する。売上・利益は百万円（事業部一覧の単位）に換算し、丸めない。既存のセグメントがあれば上書きを選んだ時だけ */
function planSegments(args: { candidate: ApplicableCandidate; selectedSegments?: boolean; overwriteSegments?: boolean; currentSegmentCount?: number }): {
  patch: SegmentPatchItem[] | null;
  skipped: FilingApplyPlan['segmentsSkipped'];
} {
  if (!args.selectedSegments) return { patch: null, skipped: 'not_selected' };
  const items = (args.candidate.segments?.items ?? []).filter((i) => i.name?.trim() && !i.requiresSourceReview);
  if (items.length === 0) return { patch: null, skipped: 'no_candidate' };
  if ((args.currentSegmentCount ?? 0) > 0 && !args.overwriteSegments) return { patch: null, skipped: 'already_filled' };
  const toMillion = (v: number | undefined) => (hasFinanceValue(v) ? v / 1_000_000 : undefined);
  return {
    patch: items.map((i) => {
      const latest = i.byYear?.at(-1);
      const amount = (key: 'revenue' | 'operatingIncome', value?: number) =>
        !latest || canApplyFinanceCell(args.candidate, 'segmentPL', i.name, latest.year, key) ? toMillion(value) : undefined;
      return { name: i.name as string, memberCode: i.memberCode, revenueMillion: amount('revenue', i.sales), profitMillion: amount('operatingIncome', i.operatingIncome) };
    }),
    skipped: null,
  };
}

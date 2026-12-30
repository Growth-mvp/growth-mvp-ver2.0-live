/* 反映・保存が終わった後の結果（反映した項目・変えなかった項目・未取得の項目）を、利用者向けの文章にする。 */
import {
  FINANCE_LABEL, FINANCE_KEYS, PROFILE_LABEL, PROFILE_KEYS, PL_KEYS, SEGMENT_BS_KEYS,
  canApplyFinanceCell, financeTableOf, hasFinanceValue, profileCandidateValue, type ApplicableCandidate, type FilingApplyPlan, type FinanceKey } from './filingCandidates';

export type ApplyReport = { applied: string[]; kept: string[]; unfetched: string[] };

export const FINANCE_SHORT_LABEL: Record<FinanceKey, string> = {
  ...FINANCE_LABEL,
  revenue: '売上高',
  operatingIncome: '営業利益',
  netIncome: '純利益',
  totalAssets: '総資産',
  netAssets: '純資産',
  cash: '現預金',
  interestBearingDebt: '有利子負債',
};

type AcquisitionStatus = '取得済み' | '一部取得' | '未取得';

export function summarizeAcquisition(candidate: ApplicableCandidate, missingPeriods: string[]) {
  const acquisitionStatus = (count: number, complete: boolean): AcquisitionStatus =>
    count === 0 ? '未取得' : complete ? '取得済み' : '一部取得';
  const profileKeys = PROFILE_KEYS.filter((key) => key !== 'businessContent');
  const profileCount = profileKeys.filter((key) => profileCandidateValue(candidate, key) !== undefined).length;
  const businessText = profileCandidateValue(candidate, 'businessContent');
  const businesses = candidate.segments?.items.filter((item) => item.name?.trim() && !item.requiresSourceReview) ?? [];
  const segmentPL = businesses.filter((item) => item.byYear?.some((row) =>
    PL_KEYS.some((k) => hasFinanceValue(row[k === 'revenue' ? 'sales' : k]) &&
      canApplyFinanceCell(candidate, 'segmentPL', item.name, row.year, k))));
  const segmentBS = candidate.segmentBS?.filter((item) => item.byYear.some((row) =>
    SEGMENT_BS_KEYS.some((k) => hasFinanceValue(row[k]) &&
      canApplyFinanceCell(candidate, 'segmentBS', item.name, row.year, k)))) ?? [];
  const segmentNames = new Set([...segmentPL, ...segmentBS].map((item) => item.name));
  const segmentDataFound = Boolean(segmentNames.size || candidate.segmentConflicts?.length ||
    candidate.segments?.items.some((item) => item.byYear?.length) || candidate.segmentBS?.some((item) => item.byYear.length));
  const companyYears = candidate.finance.map(({ year, ...row }) => ({
    year,
    fields: FINANCE_KEYS.filter((key) => row[key] && canApplyFinanceCell(candidate, financeTableOf(key), null, year, key)),
  })).filter(({ fields }) => fields.length);
  const yearsFound = new Set(candidate.finance.filter((row) => FINANCE_KEYS.some((key) => hasFinanceValue(row[key]?.value)))
    .map(({ year }) => year)).size;
  const coreFinance: FinanceKey[] = ['revenue', 'operatingIncome', 'netIncome', 'totalAssets', 'netAssets'];
  const entries = candidate.policy?.entries.filter((e) => !e.requiresSourceReview &&
    e.kind !== '要確認' && e.kind !== '未開示' && e.text.trim()) ?? [];
  const proposals = entries.filter((e) => e.key === 'strength' || e.key === 'weakness');
  const policy = entries.filter((e) => e.key !== 'strength' && e.key !== 'weakness');
  const financeReview = candidate.financeReview ?? [];
  const heldEvidence = Object.entries(candidate.evidence ?? {}).filter(([, e]) => (e.requiresSourceReview && !e.reviewedByUser) || !e.unit);
  const heldCompany = heldEvidence.some(([key]) => key.startsWith('["company'));
  const heldSegment = heldEvidence.some(([key]) => key.startsWith('["segment')) || Boolean(candidate.segmentConflicts?.length);
  const hasHeldItems = heldEvidence.length > 0 || financeReview.length > 0 || heldSegment ||
    Boolean(candidate.policy?.entries.some((e) => e.kind === '要確認' || e.requiresSourceReview)) ||
    Boolean(candidate.segments?.items.some((item) => item.requiresSourceReview)) ||
    Object.values(candidate.profileExtra).some((field) => field?.requiresSourceReview) ||
    candidate.issues.some((issue) => /会社名が異なるため除外|出典どうしで記載が違う/.test(issue));
  const completeCompany = !heldCompany && !financeReview.length && !missingPeriods.length &&
    companyYears.length >= 5 && companyYears.every(({ fields }) => coreFinance.every((key) => fields.includes(key)));
  const completeSegment = !heldSegment && segmentNames.size > 0 &&
    segmentPL.length === segmentNames.size && segmentBS.length === segmentNames.size &&
    businesses.every((item) => segmentNames.has(item.name));
  return {
    hasHeldItems,
    financeReview,
    categories: [
      { label: '企業基本情報', status: acquisitionStatus(profileCount, profileCount === profileKeys.length) },
      { label: '事業名・事業概要', status: acquisitionStatus(businesses.length + Number(Boolean(businessText)),
        businesses.length > 0 && Boolean(businessText || businesses.every((item) => item.summary?.trim()))),
      },
      { label: '全社財務データ', status: acquisitionStatus(yearsFound, completeCompany),
        detail: yearsFound === companyYears.length ? `${yearsFound}期` : `${yearsFound}期・反映可能${companyYears.length}期`,
      },
      { label: '事業別財務データ', status: acquisitionStatus(Number(segmentDataFound), completeSegment) },
      { label: '経営理念・MVV・経営方針', status: acquisitionStatus(policy.length,
        Boolean(policy.some((e) => e.key === 'thought') && ['mission', 'vision', 'value'].every((key) => policy.some((e) => e.key === key)))),
      },
      { label: '強み・弱みのAI提案', status: acquisitionStatus(proposals.length, proposals.length === 2) },
    ],
  };
}

const FILL_TARGETS: Array<{ label: string; missing: (c: ApplicableCandidate) => boolean }> = [
  { label: '業種（東証33業種として区分できず）', missing: (c) => profileCandidateValue(c, 'industry') === undefined },
  { label: '所在地', missing: (c) => profileCandidateValue(c, 'location') === undefined },
  { label: '従業員数', missing: (c) => profileCandidateValue(c, 'employees') === undefined },
  { label: '事業内容', missing: (c) => profileCandidateValue(c, 'businessContent') === undefined },
];

export function buildApplyReport(args: { plan: FilingApplyPlan; candidate: ApplicableCandidate; missingPeriods: string[] }): ApplyReport {
  const { plan, candidate } = args;
  const applied: string[] = [];
  const kept: string[] = [];
  const unfetched: string[] = [];

  if (plan.profileApplied.length > 0) applied.push(`企業情報：${plan.profileApplied.map((k) => PROFILE_LABEL[k]).join('、')}`);
  if (plan.financeApplied.length > 0) {
    const years = plan.financeApplied.map((a) => a.year).sort((a, b) => a - b);
    applied.push(`財務：${years.join('・')}年度`);
  }
  if (plan.segmentsPatch) applied.push(`事業セグメント：${plan.segmentsPatch.length}件`);
  if (plan.segmentPlPatch) {
    const names = Object.keys(plan.segmentPlPatch).length;
    const years = [...new Set(Object.values(plan.segmentPlPatch).flat().map((r) => r.year))].sort((a, b) => a - b);
    applied.push(`事業別PL：${names}事業（${years.join('・')}年度）`);
  }
  if (plan.segmentBsPatch) {
    const names = Object.keys(plan.segmentBsPatch).length;
    const years = [...new Set(Object.values(plan.segmentBsPatch).flat().map((r) => r.year))].sort((a, b) => a - b);
    applied.push(`事業部別BS：${names}事業（${years.join('・')}年度）`);
  }

  const keptProfile = plan.profileSkipped.filter((s) => s.reason === 'already_filled').map((s) => PROFILE_LABEL[s.key]);
  if (keptProfile.length > 0) kept.push(`登録済みのため変えていない企業情報：${keptProfile.join('、')}`);
  const keptYears = [...new Set(plan.financeSkipped.filter((s) => s.reason === 'already_filled').map((s) => s.year))].sort((a, b) => a - b);
  if (keptYears.length > 0) kept.push(`登録済みと違う財務（上書きせず残した）：${keptYears.join('・')}年度`);

  for (const t of FILL_TARGETS) if (t.missing(candidate)) unfetched.push(t.label);
  if (!candidate.segments?.items.some((item) => item.name?.trim() && !item.requiresSourceReview)) unfetched.push('事業セグメント');
  const fy = candidate.fiscalYear;
  if (fy !== null) {
    const have = new Set(candidate.finance.filter((y) =>
      FINANCE_KEYS.some((k) => y[k] && canApplyFinanceCell(candidate, financeTableOf(k), null, y.year, k))).map((y) => y.year));
    const missingYears: number[] = [];
    for (let y = fy - 4; y <= fy; y++) if (!have.has(y)) missingYears.push(y);
    if (missingYears.length > 0) unfetched.push(`財務（${missingYears.join('・')}年度の反映可能な数値なし）`);
    for (const k of FINANCE_KEYS) {
      const years = candidate.finance.filter((y) => !y[k] || !canApplyFinanceCell(candidate, financeTableOf(k), null, y.year, k)).map((y) => y.year);
      if (years.length > 0 && years.length < candidate.finance.length) unfetched.push(`${FINANCE_SHORT_LABEL[k]}（${years.join('・')}年度）`);
    }
  }
  for (const p of args.missingPeriods) unfetched.push(`${p}の有価証券報告書`);

  return { applied, kept, unfetched };
}

export function formatApplyReportText(args: { companyName: string; report: ApplyReport }): string {
  const { report } = args;
  const lines = [
    `「${args.companyName}」の情報を反映し、保存しました。`,
    report.applied.length > 0 ? `反映：${report.applied.join('／')}` : '反映：変更した項目はありません（すべて登録済みと同じ）',
    ...report.kept,
    report.unfetched.length > 0 ? `未取得・保留：${report.unfetched.join('、')}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

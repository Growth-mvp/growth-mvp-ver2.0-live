const yenPerUnit = new Map([
  ['円', 1], ['千円', 1e3], ['万円', 1e4], ['百万円', 1e6], ['億円', 1e8],
]);

export type CompanyActual = { year: number; sales: number | undefined; operatingProfit: number | undefined };
type SegmentActual = { name?: string; fiscalYear?: number; operatingIncomeYen?: number; revenueYen?: number };

function getTarget(targets: unknown, labels: string[]) {
  if (!Array.isArray(targets)) return;
  const matches = targets.filter((row) => row && typeof row.label === 'string' && labels.includes(row.label.trim()));
  if (matches.length !== 1) return;
  const { base, unit, dueYear } = matches[0];
  const multiplier = typeof unit === 'string' ? yenPerUnit.get(unit.trim()) : undefined;
  if (!multiplier || typeof base !== 'number' || !Number.isFinite(base) || !Number.isInteger(dueYear)) return;
  return { amountYen: Math.round(base * multiplier), year: dueYear as number };
}

/** Compare confirmed consolidated actuals with consolidated targets; segment scenarios require reconciliation. */
export function buildStrategyProfitScenarios(
  actual: CompanyActual | undefined, confirmedYears: unknown, targets: unknown, segmentActuals: SegmentActual[],
) {
  if (!actual || !Array.isArray(confirmedYears) || !confirmedYears.includes(actual.year) ||
      typeof actual.sales !== 'number' || !Number.isFinite(actual.sales) ||
      typeof actual.operatingProfit !== 'number' || !Number.isFinite(actual.operatingProfit)) return;

  const sales = getTarget(targets, ['売上', '売上高']);
  const profit = getTarget(targets, ['営業利益']);
  if (!sales || !profit || sales.year !== profit.year || profit.year <= actual.year) return;
  const profitYen = Math.round(actual.operatingProfit * 1e6);
  const salesYen = Math.round(actual.sales * 1e6);
  const salesGap = sales.amountYen - salesYen;
  const profitGap = profit.amountYen - profitYen;
  if (profitGap <= 0) return;
  const incrementalMargin = salesGap > 0 ? Number((profitGap / salesGap * 100).toFixed(1)) : undefined;

  const reliableSegments = segmentActuals.filter(
    (row): row is Required<SegmentActual> => Boolean(row?.name) && row.fiscalYear === actual.year &&
      Number.isSafeInteger(row.operatingIncomeYen) && Number.isSafeInteger(row.revenueYen),
  );
  const losses = reliableSegments.filter((row) => row.operatingIncomeYen < 0);
  const total = reliableSegments.reduce((sum, row) => sum + row.operatingIncomeYen, 0);
  const segmentSales = reliableSegments.reduce((sum, row) => sum + row.revenueYen, 0);
  const loss = losses.length === 1 && reliableSegments.length === segmentActuals.length &&
    new Set(reliableSegments.map(({ name }) => name)).size === reliableSegments.length && total === profitYen && segmentSales === salesYen
    ? losses[0] : undefined;
  const remainingGap = loss ? profitGap + loss.operatingIncomeYen : 0;
  return {
    actualYear: actual.year,
    targetYear: profit.year,
    incrementalMargin,
    breakEven: loss && remainingGap > 0 ? {
      name: loss.name,
      remainingGapMillionYen: remainingGap / 1e6,
    } : undefined,
  };
}

export function missingProfitScenarioProse(body: string, scenarios: ReturnType<typeof buildStrategyProfitScenarios>): string {
  if (!scenarios) return '';
  const { actualYear, targetYear, incrementalMargin, breakEven } = scenarios;
  const normalized = body.normalize('NFKC');
  const prose: string[] = [];
  if (incrementalMargin !== undefined && !(normalized.includes(`${incrementalMargin}%`) && /横ばい|据え置|変わら|同水準|維持/.test(normalized))) {
    prose.push(`${actualYear}年度の既存事業の営業利益が横ばいで、${targetYear}年度までの増収分だけで目標との差を埋めると仮定すると、増収分に約${incrementalMargin}％の営業利益率が必要になる。この試算を出発点に、増収で得る利益と既存事業の採算改善で積み上げる利益を分けて判断する。`);
  }
  if (breakEven) {
    const amount = breakEven.remainingGapMillionYen;
    const oku = amount >= 100 ? Number((amount / 100).toFixed(2)) : undefined;
    const roundedMillion = Number(amount.toFixed(2));
    const hasAmount = moneyAmountsMatch(normalized, amount);
    const describesBreakEven = /(?:収支均衡|損益均衡|赤字を解消|損失を解消)/u.test(normalized);
    const describesOtherBusiness = /(?:他事業|その他の事業|[\p{L}\p{N}・ー]{2,30})(?:の)?(?:営業利益|利益)(?:が|は)?[\s\S]{0,20}(?:横ばい|同水準|維持)/u.test(normalized);
    if (!(hasAmount && describesBreakEven && describesOtherBusiness)) {
      const displayAmount = oku !== undefined ? `${oku}億円` : `${roundedMillion}百万円`;
      prose.push(`${breakEven.name}を収支均衡まで改善し、他事業の営業利益が横ばいと仮定しても、${targetYear}年度の目標には約${displayAmount}の利益の上積みが必要である。黒字化の先に、その利益をどこから確保するかを決める必要がある。`);
    }
  }
  return prose.join('');
}

function moneyAmountsMatch(text: string, expectedMillionYen: number): boolean {
  const normalized = text.normalize('NFKC').replaceAll(',', '');
  const candidates: number[] = [];
  const covered: Array<[number, number]> = [];

  // 1億1,600万円のような複合表記は、億円と万円の両方を加算する。
  const compound = /(\d+(?:\.\d+)?)億\s*(\d+(?:\.\d+)?)万円/g;
  for (const match of normalized.matchAll(compound)) {
    candidates.push(Number(match[1]) * 100 + Number(match[2]) * 0.01);
    covered.push([match.index ?? 0, (match.index ?? 0) + match[0].length]);
  }

  const token = /(\d+(?:\.\d+)?)(百万円|億円|億|万円|千円|円)/g;
  for (const match of normalized.matchAll(token)) {
    const index = match.index ?? 0;
    if (covered.some(([start, end]) => index >= start && index < end)) continue;
    const value = Number(match[1]);
    const multiplier = match[2] === '百万円' ? 1
      : match[2] === '億円' || match[2] === '億' ? 100
      : match[2] === '万円' ? 0.01
      : match[2] === '千円' ? 0.001
      : 1 / 1_000_000;
    candidates.push(value * multiplier);
  }

  const roundingToleranceMillionYen = Math.max(0.3, Math.abs(expectedMillionYen) * 0.005);
  return candidates.some((value) => Math.abs(value - expectedMillionYen) <= roundingToleranceMillionYen);
}

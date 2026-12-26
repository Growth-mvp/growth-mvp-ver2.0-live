import type { CompanyTarget, MidtermStrategy, StoryChapter } from '@/types/strategy';
import { pickFinancialTargets } from './finalDocument';

export type DocumentCheckIssue =
  | { kind: 'target_mismatch'; metric: '売上' | '営業利益'; targetText: string; mentions: string[] }
  | { kind: 'internal_term'; snippets: string[] }
  | { kind: 'midterm_missing' }
  | { kind: 'field_missing'; label: string };

const KEY_MIDTERM_FIELDS: Array<[keyof MidtermStrategy, string]> = [
  ['targetVisionForMidterm', '目指す姿'],
  ['priorityStrategicThemes', '重点戦略テーマ'],
  ['companyWideDecisionCriteria', '全社共通の判断基準'],
  ['deploymentPrinciplesForUnits', '部門・社員への展開方針'],
];

const UNIT_TO_OKU: Record<string, number> = {
  円: 1e-8,
  千円: 1e-5,
  万円: 1e-4,
  百万円: 1e-2,
  億円: 1,
};

// 金額の前に別の指標や数値があれば、その指標を飛び越えて結び付けない。
const MONEY_MENTION = /(売上高?|営業利益)(?!率|高?成長率)((?:(?!売上|営業利益|営業損失)[^。、；\n\d%％]){0,24}?)([-−▲]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(億円|百万円|万円|千円|円)/g;
const INTERNAL_TERM = /STAGE\s*\d/gi;

function snippetAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 12);
  return text.slice(start, Math.min(text.length, index + length + 12)).replace(/\s+/g, ' ');
}

function targetToOku(base: number, unit: string): number | null {
  const factor = UNIT_TO_OKU[unit.trim()];
  return factor == null ? null : base * factor;
}

/** 本文の数値を、書かれた桁数で丸めた誤差（半単位）の中に目標があれば一致とみなす。1.8億円と175百万円（1.75億円）は一致する */
function matchesWrittenPrecision(written: string, unit: string, targetOku: number): boolean {
  const factor = UNIT_TO_OKU[unit.trim()];
  if (factor == null) return true;
  const value = Number(written.replace(/,/g, '').replace(/[−▲]/, '-'));
  const decimals = (written.split('.')[1] ?? '').length;
  const targetInUnit = targetOku / factor;
  return Math.abs(value - targetInUnit) <= 0.5 * 10 ** -decimals + 1e-9;
}

// 年度・範囲は同じ文の列挙内で引き継ぐ。目標の明示がない金額は比較しない。
function* companyGoals(text: string) {
  for (const sentence of text.split(/[。；\n]/)) {
    const amounts = [...sentence.matchAll(MONEY_MENTION)];
    let year: number | undefined;
    let business = false;
    let target = false;
    let end = 0;
    for (const [i, m] of amounts.entries()) {
      const start = m.index!;
      const before = sentence.slice(end, start);
      end = start + m[0].length;
      const next = sentence.slice(end, amounts[i + 1]?.index);
      const after = next.split(/[、・]/)[0];
      const local = before.split(/[、・]/).pop()! + m[2];
      const paired = amounts[i + 1];
      const pairedMetrics = paired && m[1] !== paired[1] && /^[、・と及び\s]*$/.test(next);
      const years = [...before.matchAll(/(?:FY\s*)?(20\d{2}|19\d{2})(?:年度?|期)|FY\s*(20\d{2})/gi)];
      const last = years[years.length - 1];
      if (last) {
        year = Number(last[1] ?? last[2]);
        target = false;
      }
      const scopes = [...before.matchAll(/全社|連結|当社全体|事業(?!年度|計画|全体の目標)|部門|セグメント|拠点/g)];
      if (scopes.length) {
        business = !/全社|連結|当社全体/.test(scopes[scopes.length - 1][0]);
        target = false;
      }
      if (!/^[、・と及び\s]*$/.test(before) || /実績|見込|予想|予測|試算|前期|前年|現状|過去|増減|改善額/.test(m[2])) target = false;
      if (/目標(?!達成|との差|まで|に必要|に対し)|計画値/.test(local) || /目標[はをが：:、\s]*$/.test(before)) target = true;
      if (business || /実績|前期|前年|現状|過去|見込|予想|予測|試算|仮定|増加|増減|改善|上積み|差額|不足|伸び|利益率|目標達成/.test(local)) continue;
      if (/^(?:の|を|と|は)?(?:増|減|改善|上積み|不足|の差|から|と仮定|と見込|の見込|の実績|の場合|なら|と予想|と試算)/.test(after)) continue;
      // 「売上…、営業利益…を目指す」のように末尾の述語を共有する場合。
      const suffix = pairedMetrics && !/実績|見込|予測|目標|改善/.test(paired[2])
        ? sentence.slice(paired.index! + paired[0].length) : next;
      if (!target && !/^\s*(?:(?:を|が|とする)?目標|(?:を|の達成を)(?:目指す|めざす|実現する|達成する|目標とする)|に設定する)/.test(suffix)) continue;
      yield { metric: m[1] === '営業利益' ? '営業利益' : '売上', year, value: m[3], unit: m[4],
        snippet: snippetAround(sentence, start, m[0].length) };
    }
  }
}

/** 確定前の検査。内容は変更せず、利用者が確認すべき点だけを返す */
export function runDocumentChecks(input: {
  chapters: StoryChapter[];
  conclusion: string;
  midtermStrategy?: MidtermStrategy;
  companyTargets?: CompanyTarget[];
}): DocumentCheckIssue[] {
  const issues: DocumentCheckIssue[] = [];
  const texts = [input.conclusion, ...input.chapters.map((c) => c.body)].filter(Boolean);

  const planTexts = Object.values(input.midtermStrategy ?? {}).flatMap(v =>
    Array.isArray(v) ? v : typeof v === 'string' ? [v] : []
  ).filter((v): v is string => typeof v === 'string');
  const goals = [...texts, ...planTexts].flatMap(text => [...companyGoals(text)]);
  const targets = pickFinancialTargets(input.companyTargets?.filter(t =>
    !/事業|部門|セグメント|改善額|増減|予測|実績|試算/.test(t?.label ?? '')
  ));
  for (const [metric, row] of [
    ['売上', targets.revenue],
    ['営業利益', targets.operatingProfit],
  ] as const) {
    if (!row) continue;
    const targetOku = targetToOku(row.base, row.unit);
    if (targetOku == null) continue;
    const mentions: string[] = [];
    for (const goal of goals) {
      if (goal.metric !== metric || (goal.year != null && row.dueYear != null && goal.year !== row.dueYear)) continue;
      if (!matchesWrittenPrecision(goal.value, goal.unit, targetOku)) mentions.push(goal.snippet);
    }
    if (mentions.length > 0) {
      const targetText = `${row.base.toLocaleString('ja-JP')} ${row.unit}${row.dueYear ? `（${row.dueYear}年度）` : ''}`;
      issues.push({ kind: 'target_mismatch', metric, targetText, mentions });
    }
  }

  const internalSnippets: string[] = [];
  for (const text of texts) {
    for (const m of text.matchAll(INTERNAL_TERM)) {
      internalSnippets.push(snippetAround(text, m.index ?? 0, m[0].length));
    }
  }
  if (internalSnippets.length > 0) issues.push({ kind: 'internal_term', snippets: internalSnippets });

  if (!input.midtermStrategy) {
    issues.push({ kind: 'midterm_missing' });
  } else {
    for (const [key, label] of KEY_MIDTERM_FIELDS) {
      const value = input.midtermStrategy[key];
      const filled = Array.isArray(value) ? value.length > 0 : typeof value === 'string' && value.trim() !== '';
      if (!filled) issues.push({ kind: 'field_missing', label });
    }
  }

  return issues;
}

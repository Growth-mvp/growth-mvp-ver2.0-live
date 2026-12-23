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

const MONEY_MENTION = /(売上高|売上|営業利益)([^。\n、]{0,24}?)(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(億円|百万円|万円|千円)/g;
const INTERNAL_TERM = /STAGE\s*\d/gi;
/** 過去の実績・前期の数値は、登録目標（将来の目標）とは別物として扱う */
const NOT_A_TARGET = /実績|前期|前年|現状|過去|3月期|最新年度\s*[=＝：:]/;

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
  const value = Number(written.replace(/,/g, ''));
  const decimals = (written.split('.')[1] ?? '').length;
  const targetInUnit = targetOku / factor;
  return Math.abs(value - targetInUnit) <= 0.5 * 10 ** -decimals + 1e-9;
}

/** 金額の記述を含む文の先頭から、その金額までの区切り（。、改行）内の文字列 */
function clauseEndingAt(text: string, index: number, matched: string): string {
  const head = text.slice(0, index);
  const cut = Math.max(head.lastIndexOf('。'), head.lastIndexOf('\n'), head.lastIndexOf('、'), head.lastIndexOf('；'));
  return head.slice(cut + 1) + matched;
}

/** 文中で最後に出てくる西暦年（「2030年度」「2026年3月期」など） */
function lastYearIn(clause: string): number | undefined {
  const years = [...clause.matchAll(/(20\d{2}|19\d{2})年/g)].map((m) => Number(m[1]));
  return years.length > 0 ? years[years.length - 1] : undefined;
}

/** 金額の記述より前の、同じ文の部分（「、」をまたぐ年度指定を拾うため） */
function sentenceBefore(text: string, index: number): string {
  const head = text.slice(0, index);
  return head.slice(Math.max(head.lastIndexOf('。'), head.lastIndexOf('\n')) + 1);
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

  const targets = pickFinancialTargets(input.companyTargets);
  for (const [metric, row] of [
    ['売上', targets.revenue],
    ['営業利益', targets.operatingProfit],
  ] as const) {
    if (!row) continue;
    const targetOku = targetToOku(row.base, row.unit);
    if (targetOku == null) continue;
    const mentions: string[] = [];
    for (const text of texts) {
      for (const m of text.matchAll(MONEY_MENTION)) {
        if (m[1] === '売上高' ? metric !== '売上' : m[1] !== metric) continue;
        const clause = clauseEndingAt(text, m.index ?? 0, m[0]);
        if (NOT_A_TARGET.test(clause)) continue;
        const year = lastYearIn(clause) ?? lastYearIn(sentenceBefore(text, m.index ?? 0));
        if (year != null && row.dueYear != null && year !== row.dueYear) continue;
        if (!matchesWrittenPrecision(m[3], m[4], targetOku)) {
          mentions.push(snippetAround(text, m.index ?? 0, m[0].length));
        }
      }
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

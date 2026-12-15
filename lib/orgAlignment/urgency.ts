import type { OrgAlignmentUrgency, UrgencyCategory, UrgencyLevel } from '@/types/org-alignment';

export type { OrgAlignmentUrgency, UrgencyCategory, UrgencyLevel };

export const URGENCY_LEVEL_LABEL: Record<UrgencyLevel, string> = {
  immediate: 'すぐに確認・連絡',
  early: '早めに確認',
  routine: '通常のすり合わせ',
};

const CATEGORY_LABEL: Record<UrgencyCategory, string> = {
  quality: '品質',
  safety: '安全',
  compliance: 'コンプライアンス',
  security: '情報セキュリティ',
  other: '関係部門',
  none: '',
};

const RISK_TERMS: Record<Exclude<UrgencyCategory, 'other' | 'none'>, string[]> = {
  safety: ['事故', '怪我', 'けが', '健康被害', '危険', '火災'],
  quality: ['基準を外れ', '基準外', '基準を満たさ', '規格外', '不良', '異物', '不具合', '検査記録', '記録と現物', '記録と実際'],
  security: ['情報漏えい', '情報漏洩', '漏えい', '漏洩', '流出', '不正アクセス'],
  compliance: ['法令違反', '違法', '不正', '改ざん', '虚偽', '隠蔽', '無資格'],
};

const SIGNAL_TERMS = ['出荷前', '出荷', '今も', '続いて', '続いている', 'このまま', 'これから', '納品前', '公開中', 'お客様に届', '顧客に届'];

const LEVEL_RANK: Record<UrgencyLevel, number> = { routine: 0, early: 1, immediate: 2 };
const CATEGORY_PRIORITY: UrgencyCategory[] = ['safety', 'quality', 'security', 'compliance'];

function findTerms(text: string, terms: string[]): string[] {
  return terms.filter((term) => text.includes(term));
}

function floorFromText(text: string): { level: UrgencyLevel; category: UrgencyCategory; terms: string[]; signals: string[] } {
  let best: { category: UrgencyCategory; terms: string[] } | null = null;
  for (const category of CATEGORY_PRIORITY) {
    const terms = findTerms(text, RISK_TERMS[category as Exclude<UrgencyCategory, 'other' | 'none'>]);
    if (terms.length === 0) continue;
    if (!best || terms.length > best.terms.length) best = { category, terms };
  }
  if (!best) return { level: 'routine', category: 'none', terms: [], signals: [] };
  const signals = findTerms(text, SIGNAL_TERMS);
  return {
    level: signals.length > 0 ? 'immediate' : 'early',
    category: best.category,
    terms: best.terms,
    signals,
  };
}

function guidanceFor(level: UrgencyLevel, category: UrgencyCategory): string {
  const label = CATEGORY_LABEL[category] || CATEGORY_LABEL.other;
  const window = `社内規程で定められた${label}の窓口`;
  if (level === 'immediate') {
    return `${label}に関わる懸念が、今も続く、または差し迫っている可能性があります。対象の出荷・提供・公開への影響を先に確認し、本人の権限と社内手順の範囲で保留を検討してください。${window}へ、通常の依頼を待たずに速やかに連絡してください。疑いのある対象者本人へ直接問いただすことは避けてください。`;
  }
  if (level === 'early') {
    return `${label}に関わる内容のため、通常のすり合わせの前に、${window}へ早めに相談することを検討してください。その前に、記録・現物・対象範囲など、確認できている事実を整理してください。`;
  }
  return '判断基準・役割・優先順位のずれを、当事者間で確認してください。下の4項目で、確認したい事実と根拠を整理します。';
}

function normalizeAiLevel(value: unknown): UrgencyLevel {
  return value === 'immediate' || value === 'early' || value === 'routine' ? value : 'routine';
}

function normalizeAiCategory(value: unknown): UrgencyCategory {
  const allowed: UrgencyCategory[] = ['quality', 'safety', 'compliance', 'security', 'other', 'none'];
  return allowed.includes(value as UrgencyCategory) ? (value as UrgencyCategory) : 'none';
}

export function resolveUrgency(aiRaw: unknown, inputText: string): OrgAlignmentUrgency {
  const ai = aiRaw && typeof aiRaw === 'object' ? (aiRaw as Record<string, unknown>) : {};
  const aiLevel = normalizeAiLevel(ai.level);
  const aiCategory = normalizeAiCategory(ai.category);
  const aiBasis = typeof ai.basis === 'string' ? ai.basis.trim().slice(0, 160) : '';

  const floor = floorFromText(inputText);
  const level: UrgencyLevel = LEVEL_RANK[floor.level] >= LEVEL_RANK[aiLevel] ? floor.level : aiLevel;

  if (floor.level !== 'routine' && LEVEL_RANK[floor.level] >= LEVEL_RANK[aiLevel]) {
    const termList = floor.terms.slice(0, 3).map((t) => `「${t}」`).join('、');
    const signalList = floor.signals.slice(0, 2).map((s) => `「${s}」`).join('、');
    const basis = floor.signals.length > 0
      ? `入力に${termList}など${CATEGORY_LABEL[floor.category]}に関わる記述と、${signalList}など今も続く・これから起きる可能性を示す記述があるため、確認が必要な可能性があります。`
      : `入力に${termList}など${CATEGORY_LABEL[floor.category]}に関わる記述があるため、確認が必要な可能性があります。現在の影響は入力からは確認できません。`;
    return { level, category: floor.category, basis, guidance: guidanceFor(level, floor.category) };
  }

  const category = aiLevel === 'routine' ? 'none' : aiCategory === 'none' ? 'other' : aiCategory;
  const basis = aiBasis || '入力からは緊急性の手がかりが確認できません。何を確認すれば判断できるかを、すり合わせの中で整理します。';
  return { level, category, basis, guidance: guidanceFor(level, category) };
}

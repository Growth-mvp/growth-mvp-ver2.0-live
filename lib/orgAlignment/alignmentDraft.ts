import type { AlignmentDraftSections } from '@/types/org-alignment';

export const ALIGNMENT_DRAFT_SECTIONS: ReadonlyArray<{ key: keyof AlignmentDraftSections; heading: string }> = [
  { key: 'facts', heading: '事実' },
  { key: 'criteria', heading: '双方の判断基準' },
  { key: 'evidence', heading: '確認したい根拠' },
  { key: 'agreement', heading: '合意したいこと' },
];

export function emptyAlignmentDraft(): AlignmentDraftSections {
  return { facts: '', criteria: '', evidence: '', agreement: '' };
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function normalizeAlignmentDraft(value: unknown): AlignmentDraftSections {
  if (typeof value === 'string') return { ...emptyAlignmentDraft(), facts: value };
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return {
      facts: asText(v.facts),
      criteria: asText(v.criteria),
      evidence: asText(v.evidence),
      agreement: asText(v.agreement),
    };
  }
  return emptyAlignmentDraft();
}

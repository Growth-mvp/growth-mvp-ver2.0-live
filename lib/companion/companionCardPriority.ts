/* 伴走の案内カードは1枚だけ表示する。非同期の結果は、それぞれの枠に入り、表示する1枚はここで決める。 */
import type { CompanionAction } from './companionEngine';

export type CompanionCardSlots = {
  risk: { card: CompanionAction; serious: boolean } | null;
  advice: CompanionAction | null;
  progress: CompanionAction | null;
};

export function pickCompanionCard(slots: CompanionCardSlots): CompanionAction | null {
  if (slots.risk?.serious) return slots.risk.card;
  if (slots.advice) return slots.advice;
  if (slots.risk) return slots.risk.card;
  return slots.progress;
}

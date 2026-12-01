/* 伴走の案内カードは1枚だけ表示する。非同期の結果は、それぞれの枠に入り、表示する1枚はここで決める。
 * 優先順位：重大な経営リスク > 節目の助言 > 進行の案内 > 重大でない経営点検（進行の案内が無い時だけ） */
import type { CompanionAction } from './companionEngine';

export type CompanionCardSlots = {
  risk: { card: CompanionAction; serious: boolean } | null;
  advice: CompanionAction | null;
  progress: CompanionAction | null;
};

export function pickCompanionCard(slots: CompanionCardSlots): CompanionAction | null {
  if (slots.risk?.serious) return slots.risk.card;
  if (slots.advice) return slots.advice;
  if (slots.progress) return slots.progress;
  return slots.risk?.card ?? null;
}

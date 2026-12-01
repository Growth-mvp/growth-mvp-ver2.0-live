/* 伴走の案内カードは1枚だけ表示する。非同期の結果は、それぞれの枠に入り、表示する1枚はここで決める。
 * 優先順位：重大な経営リスク > 節目の助言 > 進行の案内 > 担当の申し出 > 重大でない経営点検
 * （担当の申し出は、担当プロジェクトが無い一般利用者にだけ出る。その利用者の点検は担当の事実が無いため後ろに置く） */
import type { CompanionAction } from './companionEngine';

export type CompanionCardSlots = {
  risk: { card: CompanionAction; serious: boolean } | null;
  advice: CompanionAction | null;
  progress: CompanionAction | null;
  outreach?: CompanionAction | null;
};

export function pickCompanionCard(slots: CompanionCardSlots): CompanionAction | null {
  if (slots.risk?.serious) return slots.risk.card;
  if (slots.advice) return slots.advice;
  if (slots.progress) return slots.progress;
  if (slots.outreach) return slots.outreach;
  return slots.risk?.card ?? null;
}

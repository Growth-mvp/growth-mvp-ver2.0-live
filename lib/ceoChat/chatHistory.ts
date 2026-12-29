import type { ReviewTarget } from './reviewTargets';
import { threadKeyOf, type ChatProposal } from '@/lib/aiOperations/proposal';

export type CeoChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  reviewTargets?: ReviewTarget[];
  execKey?: string;
  /** 回答が得られた相談の対象。STAGE5への反映の可否に使う（相談履歴の絞り込みには使わない） */
  consultKey?: string;
  /** AIの回答として得られた本文（挨拶・エラー文では付かない）。入力欄への反映の対象に使う */
  answered?: boolean;
  /** AIの回答が示した操作の提案。利用者の同意の後に、提案時の内容のまま反映する */
  operationProposal?: ChatProposal;
  /** AIの回答が扱った計画（回答の印から、現在の戦略の計画として照合したもの）。「先ほど」の対象に使う */
  discussedTarget?: { projectId: string; title: string; departmentName: string; companyId: string; strategyId: string };
};

export const CEO_CHAT_GREETING: CeoChatMessage[] = [
  { role: 'assistant', content: 'こんにちは！\n\nここでの相談は、あなたの許可なく社内に共有されません。\n\n周りには聞けないこと、言いにくいことも、気軽に話してください。' },
];

export const CEO_CHAT_MAX_MESSAGES = 100;
export const CEO_CHAT_MAX_MESSAGE_CHARS = 8_000;
export const CEO_CHAT_MAX_TOTAL_CHARS = 300_000;

// サーバー側（ask-ceo-agent の sanitizeAskMessages）は直近12件まで。今回の発言を含めて10件以内に収める
export const ASK_HISTORY_MAX_MESSAGES = 9;
export const ASK_HISTORY_MAX_CHARS = 8_000;

const TRUNCATED_SUFFIX = '…（文字数上限のため省略）';

export function enforceChatLimits(messages: CeoChatMessage[]): CeoChatMessage[] {
  const capped = messages.map((m) =>
    m.content.length > CEO_CHAT_MAX_MESSAGE_CHARS
      ? { ...m, content: m.content.slice(0, CEO_CHAT_MAX_MESSAGE_CHARS - TRUNCATED_SUFFIX.length) + TRUNCATED_SUFFIX }
      : m
  );
  let kept = capped.length > CEO_CHAT_MAX_MESSAGES ? capped.slice(-CEO_CHAT_MAX_MESSAGES) : capped;
  let total = kept.reduce((sum, m) => sum + m.content.length, 0);
  while (total > CEO_CHAT_MAX_TOTAL_CHARS && kept.length > 1) {
    total -= kept[0].content.length;
    kept = kept.slice(1);
  }
  return kept;
}

export function buildAskHistory(messages: CeoChatMessage[]): CeoChatMessage[] {
  const picked: CeoChatMessage[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0 && picked.length < ASK_HISTORY_MAX_MESSAGES; i--) {
    const m = messages[i];
    if (chars + m.content.length > ASK_HISTORY_MAX_CHARS) break;
    picked.unshift(m);
    chars += m.content.length;
  }
  return picked;
}

export function askHistoryOfThread(messages: CeoChatMessage[], threadKey: string): CeoChatMessage[] {
  return buildAskHistory(messages.filter((m) => threadKeyOf(m) === threadKey));
}

// One-time cleanup for versions that persisted chat history. Never read or write this key.
export const CEO_CHAT_LEGACY_SNAPSHOT_KEY = 'growth-ceo-chat-history';

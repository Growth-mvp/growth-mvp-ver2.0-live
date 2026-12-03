/* AIが相談の中で示す操作の提案（全STAGE共通の基盤）。
 * 提案は、AIの回答と一緒に、提案時の内容のまま会話の中に保持する（同意の後にAIが作り直さない）。
 * 反映は利用者の同意の後に、既存の操作処理（直接反映・承認カード）で行う。純粋な判定だけを置き、保存はしない。 */
import type { Stage2Op } from '@/lib/stage2/stage2Input';
import {
  asksProposalQuestion,
  isNegatedOrDeferred,
  parseOperationCandidate,
  type ConsultOperationCandidate,
} from './consultOperation';

export type ProposedOp = ConsultOperationCandidate | Stage2Op;

export type ProposalStatus = 'open' | 'accepted' | 'declined' | 'closed';

export type ChatProposal = {
  status: ProposalStatus;
  op: ProposedOp;
  key: string;
  userId: string;
  companyId: string;
  strategyId: string;
  /** 提案時の対象の状態。同意の時点で同じかを照合する */
  signature: string;
  createdAt: number;
  expiresAt: number;
};

export const PROPOSAL_TTL_MS = 15 * 60_000;
const DECLINED_KEYS_MAX = 50;

function fnv1a(text: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 提案の鍵：内容（操作の種類と値）から作る。同じ内容の提案は同じ鍵になる（再提案・否定の照合に使う） */
export function proposalKeyOf(op: ProposedOp): string {
  const text = canonicalJson(op);
  return fnv1a(text, 0x811c9dc5) + fnv1a(text, 0x9e3779b9);
}

/** 画面やサーバーから戻された提案の操作を、形だけ確かめる（内容の検証はサーバーの取り出し時に行う） */
export function parseProposedOp(raw: unknown): ProposedOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const kind = (raw as { kind?: unknown }).kind;
  if (typeof kind !== 'string') return null;
  if (kind === 'stage1.issue') return parseOperationCandidate(raw);
  return raw as Stage2Op;
}

const NORMALIZE_STRIP = /[\s。、，,.!！?？]+/g;
const CONSENT_WORD =
  /^(?:はい|うん|ええ|そうですね|いいですね)?(?:お願いします|お願い|お願いいたします|お願いできますか|そうして(?:ください|ほしい)?|そうしましょう|それでお願いします|それで|ぜひ(?:お願いします)?|よろしく(?:お願いします)?|OK|ok|オッケー|了解(?:です)?|承知(?:しました)?|はい|うん|ええ)$/;
const CONSENT_MAX = 20;

/** 提案への同意か（「はい」「お願いします」「そうして」など、同意の語だけの発言に限る） */
export function isProposalConsent(text: string): boolean {
  const t = text.replace(NORMALIZE_STRIP, '');
  if (!t || t.length > CONSENT_MAX) return false;
  return CONSENT_WORD.test(t);
}

export type ProposalIdentity = { userId: string; companyId: string; strategyId: string };

export type ProposalReplyDecision =
  | { kind: 'accept' }
  | { kind: 'decline' }
  | { kind: 'close' }
  | { kind: 'hold' }
  | { kind: 'discard'; reason: 'expired' | 'scope' | 'changed' };

const REGISTRATION_REQUEST = /(登録|記録|追加|入れ)(して|してください|しておいて|しておいてください|してほしい|してほしいです|お願いします|お願い)$/;
const QUESTION_CUE = /[?？]$|なぜ|どうして|理由|どういう|どんな|とは/;

/** 提案の内容を、登録・記録してほしいという依頼か（「では登録して」「これを登録してください」など） */
const EXPLICIT_ISSUE_INSTRUCTION = /経営課題(として|に)[^。]*?を(追加|登録|記録|入れ)/;

/** 課題の内容を明示した依頼（「経営課題として〇〇を追加して」）。開いている提案の登録ではなく、明示の操作として扱う */
export function isExplicitIssueInstruction(text: string): boolean {
  return EXPLICIT_ISSUE_INSTRUCTION.test(text.replace(NORMALIZE_STRIP, ''));
}

/** 提案の内容を、登録・記録してほしいという依頼か（「では登録して」「これを登録してください」など） */
export function isProposalRegistration(text: string): boolean {
  const t = text.replace(NORMALIZE_STRIP, '');
  return !!t && t.length <= 60 && REGISTRATION_REQUEST.test(t) && !isNegatedOrDeferred(text) && !isExplicitIssueInstruction(text);
}

/** 提案の後に、利用者が新しい話題を出していれば、その発言（問い・同意・依頼・否定ではないもの）。指示語の対象が曖昧になる */
export function newTopicSince<T extends ThreadMessage>(messages: T[], since: T, execKey: string): string | null {
  const start = messages.indexOf(since) + 1;
  if (start <= 0) return null;
  for (const m of messages.slice(start)) {
    const text = (m as { content?: string }).content ?? '';
    if (m.role !== 'user' || threadKeyOf(m) !== execKey || !text.trim()) continue;
    if (isProposalConsent(text) || isProposalRegistration(text) || isProposalQuestion(text) || isNegatedOrDeferred(text)) continue;
    return text.trim();
  }
  return null;
}

/** 提案について確認している発言（理由・意味を聞く）。提案は閉じず、通常の相談として答える */
export function isProposalQuestion(text: string): boolean {
  return QUESTION_CUE.test(text.replace(NORMALIZE_STRIP, '')) && !isNegatedOrDeferred(text);
}

/** 提案の直後の発言を、どう扱うかを決める。同意・登録の依頼は、提案時の内容のまま反映の候補になる。否定・話題変更は提案を閉じ、確認の質問は提案を保持する */
export function decideProposalReply(input: {
  proposal: ChatProposal;
  text: string;
  now: number;
  identity: ProposalIdentity;
  signatureNow: string;
}): ProposalReplyDecision {
  const p = input.proposal;
  if (isProposalConsent(input.text) || isProposalRegistration(input.text)) {
    const sameScope =
      p.userId === input.identity.userId &&
      p.companyId === input.identity.companyId &&
      p.strategyId === input.identity.strategyId;
    if (!sameScope) return { kind: 'discard', reason: 'scope' };
    if (input.now > p.expiresAt) return { kind: 'discard', reason: 'expired' };
    if (p.signature !== input.signatureNow) return { kind: 'discard', reason: 'changed' };
    return { kind: 'accept' };
  }
  if (isNegatedOrDeferred(input.text)) return { kind: 'decline' };
  // 話題が変わっても、提案は残す（指示語・同意の対象が曖昧になるときは、確認してから決める）
  return { kind: 'hold' };
}

/** 同意されたが、保持されている提案がない（直前のAIが反映の問いかけをしていた）ときの、AIへの指示 */
export const CONSENT_WITHOUT_PROPOSAL_NOTE = [
  '【同意への対応】',
  '- 利用者は「お願いします」などと同意したが、保持されている反映の提案はない。',
  '- 「追記しました」「反映します」と書いて、反映したことにしてはならない。',
  '- 直前の相談の内容から反映案を1つ作り、回答の最後の行に提案の印（<<PROPOSE …>>）を書き、「この内容で追記しましょうか？」と尋ねる。案が作れないときは、何を反映するかを尋ねる。',
].join('\n');

/** 同意の発言で、直前のAIの回答が反映の問いかけをしていたのに、提案が保持されていないか */
export function consentWithoutProposal(input: { lastUser: string; previousAssistant: string; openProposal: boolean }): boolean {
  return !input.openProposal && isProposalConsent(input.lastUser) && asksProposalQuestion(input.previousAssistant);
}

type ThreadMessage = { role: string; execKey?: string; consultKey?: string; operationProposal?: ChatProposal };

/** 利用者の発言は execKey、AIの回答は consultKey で、どの相談の中かを表す */
export function threadKeyOf(m: ThreadMessage): string {
  return (m.role === 'user' ? m.execKey : m.consultKey) ?? '';
}

/** 同じ相談の中で、最後に示された提案が、まだ開いているもの（確認の質問が入っても、提案は閉じない） */
export function openProposalMessageOf<T extends ThreadMessage>(messages: T[], execKey: string): T | null {
  const last = [...messages].reverse().find((m) => m.role === 'assistant' && threadKeyOf(m) === execKey && m.operationProposal);
  return last?.operationProposal?.status === 'open' ? last : null;
}

/** 同じ相談の中で、まだ開いている経営課題の提案（新しい順・内容の重複を除く） */
export function openIssueProposalsOf<T extends ThreadMessage>(messages: T[], execKey: string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const m of [...messages].reverse()) {
    const p = m.operationProposal;
    if (m.role !== 'assistant' || threadKeyOf(m) !== execKey || !p || p.status !== 'open' || p.op.kind !== 'stage1.issue') continue;
    if (seen.has(p.key)) continue;
    seen.add(p.key);
    out.push(m);
  }
  return out;
}

/** 同じ相談の中で、選ばれた経営課題以外の開いている課題の提案を閉じる（古い提案を、後で自動的に選ばないため） */
export function closeOtherOpenIssues<T extends ThreadMessage>(messages: T[], execKey: string, keepKey: string): T[] {
  return messages.map((m) =>
    m.role === 'assistant' &&
    threadKeyOf(m) === execKey &&
    m.operationProposal?.status === 'open' &&
    m.operationProposal.op.kind === 'stage1.issue' &&
    m.operationProposal.key !== keepKey
      ? { ...m, operationProposal: { ...m.operationProposal, status: 'closed' as const } }
      : m,
  );
}

export type RegistrationTarget<T> = { kind: 'chosen'; message: T } | { kind: 'ask'; titles: string[]; topic: string | null };

/** 「これを登録して」が、開いている経営課題のどれを指すか。候補が一つ、または題名で指定されていれば決まる。決まらないときは候補名を示して確認する */
export function registrationTargetOf<T extends ThreadMessage>(text: string, candidates: T[], topic: string | null): RegistrationTarget<T> {
  const titleOf = (m: T) => (m.operationProposal?.op as { title?: string } | undefined)?.title ?? '';
  const squash = (s: string) => s.replace(NORMALIZE_STRIP, '');
  const named = candidates.filter((m) => titleOf(m) && squash(text).includes(squash(titleOf(m))));
  if (named.length === 1) return { kind: 'chosen', message: named[0] };
  if (candidates.length === 1 && topic === null) return { kind: 'chosen', message: candidates[0] };
  return { kind: 'ask', titles: candidates.map(titleOf).filter(Boolean), topic };
}

/** 同じ相談の中で否定された提案の鍵（同じ内容を繰り返し提案しないために、AIへ渡す） */
export function declinedProposalKeysOf(messages: ThreadMessage[], execKey: string): string[] {
  const keys = messages
    .filter((m) => threadKeyOf(m) === execKey && m.operationProposal?.status === 'declined')
    .map((m) => m.operationProposal!.key);
  return [...new Set(keys)].slice(-DECLINED_KEYS_MAX);
}

/* STAGE4 の実行計画書への、音声・文字の指示の解釈と変更内容の作成（AIは呼ばない。保存もしない）。
 * 計画書の草案（aiDraft）は変えず、利用者の修正（userEdits）の項目だけを作る。 */

export type Stage4Intent =
  | { kind: 'generate' }
  | { kind: 'goal'; addition: string }
  | { kind: 'due'; actionHint: string; dueText: string }
  | { kind: 'action-title'; actionHint: string; title: string }
  | { kind: 'action-field'; actionHint: string; field: 'owner' | 'content' | 'deliverable' | 'exit'; value: string }
  | { kind: 'kpi-target'; kpiHint: string; target: string }
  | { kind: 'kpi-field'; kpiHint: string; field: 'due' | 'owner'; value: string }
  | { kind: 'finance-amount'; label: string; amountYen: number }
  | { kind: 'action-add'; title?: string; ownerRole?: string; dueYm?: string }
  | { kind: 'save' }
  | { kind: 'adopt' };

export type Stage4Change = { itemId: string; label: string; before: string; after: string };

export type Stage4Draft = {
  section1?: { goalState?: { text?: string } };
  section2?: { actions?: Array<{ order: number; title: string; dueYm?: string; ownerRole?: string; mechanism?: { stateChange?: string | null } | null; deliverable?: string | null; exitCondition?: string | null }> };
  section4?: { financeItems?: Array<{ key: string; label: string }> };
  section3?: { kpis?: Array<{ key: string; label: string; target: number | string; unit?: string | null; due?: string | null; owner?: string | null }> };
};

const DUE_CUE = /期限を(.+?)に(?:変更|変えて|して|修正)/;
const DUE_CHANGE_NO_DATE = /^(.*?)期限を(?:変えて|変更して|修正して)$/;
const DUE_TARGET_CUE = /案件|計画|実施事項|行動|どちら|どれ|片方|いずれ/;
const GOAL_PATTERN = /目的に(.+?)を?(?:追加|加え|入れ|足し)(?:して|て)?\s*$/;
const GOAL_CUE = /目的に.+(?:追加|加え|入れ|足し)/;
const GENERATE_PATTERN = /実行計画書?を(?:作って|作成して|つくって|作成|作って)/;
const ACTION_ADD_PATTERN = /実施事項に.+(?:追加|加え)/;
const ACTION_TITLE_PATTERN = /(?:実施事項|行動)(?:の)?(.+?)を「?(.+?)」?(?:に変更|に修正|にして|へ変更)(?:して|してください)?$/;
const ACTION_FIELD_PATTERN = /(?:実施事項|行動)[「『](.+?)[」』]の(担当者|担当|主な内容|内容|成果物名|成果物|完了の条件|完了条件|次に進める条件)を[「『](.+?)[」』](?:に変更|に修正|にして|へ変更)(?:して|してください)?$/;
// KPI目標値の変更案を作成する。指示は対象名と具体的な値・単位がある時だけ受ける。
const KPI_TARGET_VERB = '(?:変更(?:して|してください)?|修正(?:して|してください)?|設定(?:して|してください)?|変え(?:て|てください)?)$';
const KPI_TARGET_PATTERN = new RegExp(`(?:KPI|指標)[「『](.+?)[」』]の(?:目標値|目標)を([0-9０-９][0-9０-９,，.]*(?:%|％|人|件|社|円|万円|倍|日|回|ポイント|pt)?)に${KPI_TARGET_VERB}`);
const KPI_TARGET_THIS_PATTERN = new RegExp(`^(?:この)?(?:KPI|指標)の(?:目標値|目標)を([0-9０-９][0-9０-９,，.]*(?:%|％|人|件|社|円|万円|倍|日|回|ポイント|pt)?)に${KPI_TARGET_VERB}`);
const KPI_FIELD_PATTERN = /(?:KPI|指標)[「『](.+?)[」』]の(判定時期|期限|担当者|担当)を[「『](.+?)[」』](?:に変更|に修正|に設定|にして)(?:して|してください)?$/;
const SAVE_PATTERN = /^(?:この内容で|この計画で|この内容を)?保存して$/;
// 能力を尋ねる質問（「実行計画を作成できますか？」）は依頼ではないので、操作にしない
const CAPABILITY_QUESTION = /(?:できま(?:す|せん)か|できる(?:のです|の)?か|可能(?:です)?か)[？?]?$/;
const ADOPT_PATTERN = /(?:計画|実行計画書?)を?採用(?:して|してください|する|します)?$/;

export function normalizeDigits(text: string): string {
  return text
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/，/g, ',')
    .replace(/％/g, '%');
}

/** 「来年3月末」「2027年3月」「今年12月」などを、YYYY-MM に直す。読めなければ null */
export function dueYmFrom(text: string, now: Date): string | null {
  const m = normalizeDigits(text).match(/(来年|今年|再来年)?\s*((?:19|20)\d{2})?\s*年?\s*(\d{1,2})\s*月/);
  if (!m) return null;
  let year = now.getFullYear();
  if (m[1] === '来年') year += 1;
  if (m[1] === '再来年') year += 2;
  if (m[2]) year = Number(m[2]);
  const month = Number(m[3]);
  if (month < 1 || month > 12) return null;
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function parseStage4Intent(text: string): Stage4Intent | null {
  const trimmed = normalizeDigits(text.trim().replace(/[。.]$/, ''));
  if (!trimmed || CAPABILITY_QUESTION.test(trimmed)) return null;
  const finance = trimmed.match(/(?:投資|財務効果)項目「([^」]+)」の金額を(\d[\d,]*)(円|万円|百万円)に変更して$/);
  if (finance) {
    const amountYen = Number(finance[2].replace(/,/g, '')) * (finance[3] === '円' ? 1 : finance[3] === '万円' ? 10000 : 1000000);
    if (Number.isSafeInteger(amountYen) && amountYen >= 0 && amountYen <= 1e15) return { kind: 'finance-amount', label: finance[1], amountYen };
    return null;
  }
  const actionAdd = trimmed.match(/実施事項に「([^」]{1,80})」を担当「([^」]{1,40})」期限「(20\d{2}-(?:0[1-9]|1[0-2]))」で追加して$/);
  if (actionAdd) return { kind: 'action-add', title: actionAdd[1], ownerRole: actionAdd[2], dueYm: actionAdd[3] };
  if (ACTION_ADD_PATTERN.test(trimmed)) return { kind: 'action-add' };
  if (SAVE_PATTERN.test(trimmed)) return { kind: 'save' };
  if (ADOPT_PATTERN.test(trimmed)) return { kind: 'adopt' };
  if (GENERATE_PATTERN.test(trimmed)) return { kind: 'generate' };
  const due = trimmed.match(DUE_CUE);
  if (due) {
    const before = trimmed.slice(0, due.index ?? 0);
    const hint = before.replace(/^.*?(?:実施事項|行動)の?/, '').replace(/の?$/, '');
    return { kind: 'due', actionHint: hint, dueText: due[1].trim() };
  }
  const dueNoDate = trimmed.match(DUE_CHANGE_NO_DATE);
  if (dueNoDate && DUE_TARGET_CUE.test(dueNoDate[1])) {
    const hint = dueNoDate[1].replace(/^.*?(?:実施事項|行動)の?/, '').replace(/の?$/, '');
    return { kind: 'due', actionHint: hint, dueText: '' };
  }
  const field = trimmed.match(ACTION_FIELD_PATTERN);
  if (field) {
    const actionHint = field[1].trim();
    const value = field[3].trim();
    const mapped = ['担当者', '担当'].includes(field[2]) ? 'owner' : ['主な内容', '内容'].includes(field[2]) ? 'content' : ['成果物名', '成果物'].includes(field[2]) ? 'deliverable' : 'exit';
    const max = mapped === 'owner' ? 40 : mapped === 'deliverable' ? 120 : mapped === 'exit' ? 160 : 1000;
    if (!actionHint || !value || value.length > max) return null;
    return { kind: 'action-field', actionHint, field: mapped, value };
  }
  const kpiField = trimmed.match(KPI_FIELD_PATTERN);
  if (kpiField) {
    const kpiHint = kpiField[1].trim();
    const value = kpiField[3].trim();
    const mapped = ['判定時期', '期限'].includes(kpiField[2]) ? 'due' : 'owner';
    if (!kpiHint || !value || value.length > (mapped === 'owner' ? 40 : 40)) return null;
    return { kind: 'kpi-field', kpiHint, field: mapped, value };
  }
  const kpiTarget = trimmed.match(KPI_TARGET_PATTERN);
  if (kpiTarget) {
    const kpiHint = kpiTarget[1].trim();
    const target = kpiTarget[2].replace(/，/g, ',');
    const numeric = Number(target.replace(/[,%％人件社円万円倍日回ポイントpt]/g, '').replace(/,/g, ''));
    if (!kpiHint || !Number.isFinite(numeric) || numeric < 0 || numeric > 1_000_000_000_000) return null;
    return { kind: 'kpi-target', kpiHint, target };
  }
  const kpiTargetThis = trimmed.match(KPI_TARGET_THIS_PATTERN);
  if (kpiTargetThis) {
    const target = kpiTargetThis[1].replace(/，/g, ',');
    const numeric = Number(target.replace(/[,%％人件社円万円倍日回ポイントpt]/g, '').replace(/,/g, ''));
    if (!Number.isFinite(numeric) || numeric < 0 || numeric > 1_000_000_000_000) return null;
    return { kind: 'kpi-target', kpiHint: '', target };
  }
  const title = trimmed.match(ACTION_TITLE_PATTERN);
  if (title) {
    const actionHint = title[1].replace(/[「『」』\s　]/g, '').trim();
    const nextTitle = title[2].replace(/[「『」』\s　]/g, ' ').trim();
    if (actionHint && nextTitle && nextTitle.length <= 120) return { kind: 'action-title', actionHint, title: nextTitle };
    return null;
  }
  if (GOAL_CUE.test(trimmed)) {
    const m = trimmed.match(GOAL_PATTERN);
    const addition = m?.[1]?.replace(/^[、,，\s]+/, '').trim() ?? '';
    return addition ? { kind: 'goal', addition } : null;
  }
  return null;
}

export function goalAfter(before: string, addition: string): string {
  const base = before.trim().replace(/[。.]\s*$/, '');
  return base ? `${base}、${addition}。` : `${addition}。`;
}

function bigrams(text: string): Set<string> {
  const s = text.replace(/[\s、。,.]/g, '');
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

/** 実施事項を、指示の語句で特定する。候補が1つに決まらなければ null（確認が必要） */
export function matchAction<T extends { order: number; title: string }>(
  actions: ReadonlyArray<T>,
  hint: string,
): T | { ambiguous: string[] } | null {
  if (actions.length === 0) return null;
  if (actions.length === 1 && hint.trim() === '') return actions[0];
  const h = bigrams(hint);
  const scored = actions
    .map((a) => {
      let shared = 0;
      for (const g of bigrams(a.title)) if (h.has(g)) shared++;
      return { action: a, score: shared };
    })
    .sort((x, y) => y.score - x.score);
  const best = scored[0];
  if (best && best.score >= 2 && !(scored[1] && scored[1].score === best.score)) return best.action;
  if (actions.length === 1 && best && best.score > 0) return actions[0];
  return { ambiguous: actions.map((a) => `${a.order}. ${a.title}`) };
}

/** 草案と現在の利用者の修正から、項目の現在の値を返す */
export function currentValueOf(draft: Stage4Draft, edits: Record<string, unknown>, itemId: string, fallback: string): string {
  if (Object.prototype.hasOwnProperty.call(edits, itemId) && typeof edits[itemId] === 'string') return String(edits[itemId]);
  return fallback;
}

export function actionsOf(draft: Stage4Draft): Array<{ order: number; title: string; dueYm: string; ownerRole: string; content: string; deliverable: string; exitCondition: string }> {
  return (draft.section2?.actions ?? []).map((a) => ({ order: a.order, title: a.title, dueYm: a.dueYm ?? '', ownerRole: a.ownerRole ?? '', content: a.mechanism?.stateChange ?? '', deliverable: a.deliverable ?? '', exitCondition: a.exitCondition ?? '' }));
}

export function goalOf(draft: Stage4Draft): string {
  return draft.section1?.goalState?.text ?? '';
}

const DAY_OR_FINER = /\d{1,2}\s*日|月\s*\d{1,2}(?!\d)|上旬|中旬|下旬/;

/** 期限は年月で保存する。日・旬（「3月15日」「3月上旬」など）が含まれるときは、黙って月に丸めず、月で確認する */
export function monthOnlyClarifyOf(dueText: string, dueYm: string): string | null {
  if (!DAY_OR_FINER.test(normalizeDigits(dueText))) return null;
  const [year, month] = dueYm.split('-');
  const y = Number(year);
  const m = Number(month);
  return `この計画は月単位です。${y}年${m}月に変更しますか？変更する場合は、「${y}年${m}月に変えて」と指示してください。`;
}

/* 画面に出す1件の草案の状態。保存・読み込み・採用・開始・競合の結果を、ここで画面の状態へ変換する（純粋関数）。 */
import type { UserEdits } from '@/lib/stage4/plan/mergeUserEdits';
import type { FinanceAnswersByKind } from '@/lib/stage4/planView/financeBridge';
import type { InvestmentRowDraft } from '@/lib/stage4/planView/investmentRows';
import type { PersistResult, StoredState } from '@/lib/stage4/plan/persistDraft';
import type { AdoptionInfo, PlanDocEvent, PlanDocRecord, StartInfo } from '@/lib/stage4/plan/planDocumentStore';
import { EMPTY_REGULATORY, regulatoryComplete, type RegulatoryRecord } from '@/lib/stage4/planView/model';
import { INITIAL_PLAN_STATE, type ProjectPlanState } from '@/lib/stage4/planView/planState';
import type { Edits } from '@/lib/stage4/planView/documentModel';
import { listEditableItems } from '@/lib/stage4/planView/regen';
import type { ProjectPlanPdfInput } from '@/lib/stage4/plan/projectPlanPdf';
import type { ProjectPlanFinance } from '@/lib/stage4/plan/projectPlanFinance';

export const toEdits = (edits: UserEdits): Edits => edits as Edits;

export type SaveView =
  | { status: 'IDLE' }
  | { status: 'SAVING' }
  | { status: 'SAVED'; version: number; mergedFromRemote: boolean }
  | { status: 'FAILED'; message: string }
  | { status: 'DENIED' }
  | {
      status: 'CONFLICT';
      conflicts: string[];
      remote: PlanDocRecord;
      local: UserEdits;
      picks: Record<string, 'local' | 'remote'>;
    };

/* サーバーが持つ記録（採用・開始・規制・操作履歴）。ブラウザ内の保存先では無い */
export type ServerState = {
  status: string;
  adoption: AdoptionInfo | null;
  startInfo: StartInfo | null;
  regulatory: RegulatoryRecord;
  events: PlanDocEvent[];
};

/* 保存できなかった項目と理由（保存操作バーに出す） */
export type SaveFailure = { area: '財務効果' | '投資・追加費用'; item: string; reason: string };

export type SaveRun = { status: 'SAVING' } | { status: 'DONE' } | { status: 'PARTIAL'; failed: SaveFailure[] };

export type PlanDocEntry = {
  /** AIが作った草案（作成後は変えない） */
  aiDraft: Record<string, unknown>;
  /** 利用者が入力した財務効果（「計画を保存」で一緒に書く。未入力の効果は無い） */
  finance?: FinanceAnswersByKind;
  /** 利用者が入力中の投資・追加費用（「計画を保存」で、そろった行だけ保存する） */
  investments?: InvestmentRowDraft[];
  /** 削除予定の投資明細のID（「計画を保存」で削除する。保存に失敗したら予定のまま残す） */
  investmentRemovals?: string[];
  /** 投資・追加費用が保存されなかった理由（計画の保存とは別。残っている間は「保存済み」と表示しない） */
  investmentUnsaved?: string | null;
  /** 保存済みの版（未保存なら null） */
  stored: StoredState | null;
  plan: ProjectPlanState;
  view: 'document' | 'start';
  save: SaveView;
  /** 「計画を保存」の一回分の結果（本文・財務効果・投資額をすべて終えてから決まる） */
  saveRun?: SaveRun | null;
  server: ServerState | null;
  /** 直近の操作の結果（採用・開始の失敗など、利用者に伝える文言） */
  notice: string | null;
};

const serverOf = (record: PlanDocRecord): ServerState => ({
  status: record.status ?? 'DRAFT',
  adoption: record.adoption ?? null,
  startInfo: record.startInfo ?? null,
  regulatory: record.regulatory ?? EMPTY_REGULATORY,
  events: record.events ?? [],
});

export const entryFromDraft = (aiDraft: Record<string, unknown>): PlanDocEntry => ({
  aiDraft,
  stored: null,
  plan: INITIAL_PLAN_STATE,
  view: 'document',
  save: { status: 'IDLE' },
  server: null,
  notice: null,
});

export const entryFromRecord = (record: PlanDocRecord): PlanDocEntry => ({
  aiDraft: record.aiDraft,
  stored: { version: record.version, base: record.userEdits, adopted: record.adopted },
  plan: {
    ...INITIAL_PLAN_STATE,
    committed: toEdits(record.userEdits),
    adopted: record.adopted,
    started: record.startInfo != null,
    regulatory: record.regulatory ?? EMPTY_REGULATORY,
  },
  view: 'document',
  save: { status: 'SAVED', version: record.version, mergedFromRemote: false },
  server: serverOf(record),
  notice: null,
});

/* サーバーが受け付けた操作の結果で、画面の状態を置き換える（採用・開始・規制の記録） */
export function entryAfterTransition(entry: PlanDocEntry, record: PlanDocRecord, notice: string | null = null): PlanDocEntry {
  return {
    ...entry,
    aiDraft: record.aiDraft,
    stored: { version: record.version, base: record.userEdits, adopted: record.adopted },
    plan: {
      ...entry.plan,
      committed: toEdits(record.userEdits),
      adopted: record.adopted,
      started: record.startInfo != null,
      regulatory: record.regulatory ?? EMPTY_REGULATORY,
    },
    save: { status: 'SAVED', version: record.version, mergedFromRemote: false },
    server: serverOf(record),
    notice,
  };
}

/* 本文の保存の結果を反映する。保存中に利用者が続けて修正した本文（参照が変わったもの）は、他の人の修正の取り込みで消さない */
export function entryAfterBodyPersist(current: PlanDocEntry, result: PersistResult, snapshotCommitted: PlanDocEntry['plan']['committed']): PlanDocEntry {
  const next = entryAfterPersist(current, result);
  if (result.status !== 'SAVED' || !result.mergedFromRemote || current.plan.committed === snapshotCommitted) return next;
  return { ...next, plan: { ...next.plan, committed: current.plan.committed } };
}

/* 保存中か（ボタンの二重押下・実行開始・再生成・PDF出力を止める判定） */
export function isSaving(entry: PlanDocEntry): boolean {
  return entry.saveRun?.status === 'SAVING' || entry.save.status === 'SAVING';
}

/* 財務効果・投資額の入力のうち、まだ保存されていないもの（入力欄に残っているもの） */
export function hasPendingInputs(entry: PlanDocEntry): boolean {
  return Object.keys(entry.finance ?? {}).length > 0 || (entry.investments ?? []).length > 0 || (entry.investmentRemovals ?? []).length > 0;
}

export type SaveBar = { tone: 'busy' | 'ok' | 'warn' | 'error'; text: string; failed: SaveFailure[] };

/* 保存操作バーの表示。「保存済み」は、本文・財務効果・投資額のすべてが終わり、未保存の入力が無いときだけ */
export function saveBarOf(entry: PlanDocEntry): SaveBar {
  const s = entry.save;
  if (isSaving(entry)) return { tone: 'busy', text: '保存中…（完了するまでお待ちください）', failed: [] };
  if (s.status === 'CONFLICT') return { tone: 'error', text: '他の人が先に保存しています。下で、項目ごとに選んでください。', failed: [] };
  if (s.status === 'DENIED') return { tone: 'error', text: 'この計画を保存する権限がありません。', failed: [] };
  if (s.status === 'FAILED') return { tone: 'error', text: s.message, failed: [] };
  const pending = hasPendingInputs(entry);
  if (entry.saveRun?.status === 'PARTIAL' && pending) {
    const areas = [...new Set(entry.saveRun.failed.map((f) => f.area))];
    return { tone: 'warn', text: `計画書は保存しました。${areas.join('・')}に未保存の項目があります。`, failed: entry.saveRun.failed };
  }
  if (!entry.stored) return { tone: 'warn', text: '未保存（「計画を保存」で保存します）', failed: [] };
  if (pending || isDirty(entry)) return { tone: 'warn', text: '未保存の修正があります。「計画を保存」を押してください。', failed: [] };
  return { tone: 'ok', text: s.status === 'SAVED' && s.mergedFromRemote ? '保存済み（他の人の修正を取り込みました）' : '保存済み', failed: [] };
}

const SAVE_RESET_NOTICE = '修正を保存したため、採用・規制の判断・実行開始を解除しました。内容を確認してから、改めて採用してください。';

/* 保存すると、サーバーが採用・規制の判断・実行開始を解除する（利用者の修正が変わり、かつ記録が残っている） */
export function saveWillReset(entry: PlanDocEntry): boolean {
  if (!entry.stored) return false;
  const changed = canonicalJson(entry.plan.committed) !== canonicalJson(entry.stored.base);
  const recorded = entry.plan.adopted || entry.plan.started || regulatoryComplete(entry.server?.regulatory ?? EMPTY_REGULATORY);
  return changed && recorded;
}

export function entryAfterPersist(entry: PlanDocEntry, result: PersistResult): PlanDocEntry {
  if (result.status === 'SAVED') {
    const { record } = result;
    const wasRecorded = entry.plan.adopted || entry.plan.started || regulatoryComplete(entry.server?.regulatory ?? EMPTY_REGULATORY);
    const isRecorded = record.adopted || record.startInfo != null || regulatoryComplete(record.regulatory ?? EMPTY_REGULATORY);
    return {
      ...entry,
      stored: result.stored,
      plan: {
        ...entry.plan,
        ...(result.mergedFromRemote ? { committed: toEdits(record.userEdits) } : {}),
        adopted: record.adopted,
        started: record.startInfo != null,
        regulatory: record.regulatory ?? EMPTY_REGULATORY,
      },
      save: { status: 'SAVED', version: record.version, mergedFromRemote: result.mergedFromRemote },
      server: serverOf(record),
      notice: wasRecorded && !isRecorded ? SAVE_RESET_NOTICE : null,
    };
  }
  if (result.status === 'CONFLICT') {
    return {
      ...entry,
      save: { status: 'CONFLICT', conflicts: result.conflicts, remote: result.remote, local: result.local, picks: {} },
    };
  }
  if (result.status === 'FAILED') return { ...entry, save: { status: 'FAILED', message: result.message } };
  return { ...entry, save: { status: 'DENIED' } };
}

/* 項目の順は保存先（jsonb）で変わるため、順を揃えて比べる */
const canonicalJson = (value: unknown): string => {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted);
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, sorted(x)])
    );
  };
  return JSON.stringify(sorted(value));
};

/* 保存されていない修正（または採用の変更）があるか */
export function isDirty(entry: PlanDocEntry): boolean {
  if (!entry.stored) return true;
  return canonicalJson(entry.plan.committed) !== canonicalJson(entry.stored.base) || entry.plan.adopted !== entry.stored.adopted;
}

/* PDFに出す内容は、保存済みの草案と保存済みの修正だけ。未保存の修正や未採用の案があるときは null（出力しない） */
export function savedPdfInput(
  entry: PlanDocEntry,
  companyName: string,
  generatedAt: string,
  finance: ProjectPlanFinance | null,
): ProjectPlanPdfInput | null {
  if (!entry.stored || isDirty(entry) || !finance) return null;
  return {
    aiDraft: entry.aiDraft,
    userEdits: toEdits(entry.stored.base),
    startInfo: entry.server?.startInfo ? { at: entry.server.startInfo.at, version: entry.server.startInfo.version } : null,
    finance,
    companyName,
    generatedAt,
  };
}

/* 計画書の本文に未保存の修正があるか。実行責任者は、開始の操作の中で保存するため、ここには含めない */
export function isBodyDirty(entry: PlanDocEntry): boolean {
  if (!entry.stored) return true;
  const body = (e: Record<string, unknown>) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'responsible'));
  return (
    canonicalJson(body(entry.plan.committed as Record<string, unknown>)) !== canonicalJson(body(entry.stored.base as Record<string, unknown>)) ||
    entry.plan.adopted !== entry.stored.adopted
  );
}

/* 画面に出す実行責任者（保存された内容）。未設定は空文字 */
export function responsibleOf(entry: PlanDocEntry): string {
  const v = (entry.plan.committed as Record<string, unknown>).responsible;
  return typeof v === 'string' ? v : '';
}

export type ConflictRow = { key: string; label: string; yours: string; theirs: string };

/* 競合の項目を、画面に出せる文言にする（元の草案の値は、修正が無い側の表示に使う） */
export function conflictRows(entry: PlanDocEntry): ConflictRow[] {
  const save = entry.save;
  if (save.status !== 'CONFLICT') return [];
  const bundle = entry.aiDraft as { rawOutput?: unknown; plan?: unknown };
  const draft = typeof bundle.rawOutput === 'string' ? JSON.parse(bundle.rawOutput) : bundle.plan;
  const items = draft ? listEditableItems(draft) : [];
  const text = (v: unknown) => (v === undefined || v === null || v === '' ? '（空欄）' : String(v));
  return save.conflicts.map((key) => {
    const item = items.find((i) => i.itemId === key);
    return {
      key,
      label: item ? `${item.label}：${item.text}` : key,
      yours: text(save.local[key] ?? item?.value),
      theirs: text(save.remote.userEdits[key] ?? item?.value),
    };
  });
}

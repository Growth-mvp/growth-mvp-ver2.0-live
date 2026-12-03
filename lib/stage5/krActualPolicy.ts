/* STAGE5：KPI実績の登録の条件。手入力・相談からの登録・承認の前の確認（サーバー）が、同じ判定を使う。
 * 担当者は施策の既存の担当者（ownerUserId）。開始は実行計画の開始の記録。中止は施策の中止月（その月は登録できる）。 */

export type KrActor = { userId: string; role: string | null };

export type KrFacts = {
  assigneeUserId: string | null;
  started: boolean;
  /** 中止した年月（YYYY-MM）。中止していなければ null */
  stopYm: string | null;
};

export type KrDenial = 'not-assignee' | 'not-started' | 'after-stop';

export const KR_DENIAL_MESSAGE: Record<KrDenial, string> = {
  'not-assignee': 'この施策の担当者（または管理職・管理者）だけが、実績を登録できます。',
  'not-started': 'この施策は実行を開始していないため、実績は登録できません。実行計画書で「実行を開始する」の後に登録してください。',
  'after-stop': '中止した月より後の実績は登録できません。',
};

const PRIVILEGED = new Set(['admin', 'manager']);

export function krActualDenial(actor: KrActor, facts: KrFacts, asOfYm: string): KrDenial | null {
  const privileged = PRIVILEGED.has(actor.role ?? '');
  if (!privileged && (!facts.assigneeUserId || facts.assigneeUserId !== actor.userId)) return 'not-assignee';
  if (!facts.started) return 'not-started';
  if (facts.stopYm && asOfYm > facts.stopYm) return 'after-stop';
  return null;
}

type AnyProject = Record<string, unknown> & { ownerUserId?: unknown; lifecycle?: { status?: unknown; stoppedAt?: unknown; changedAt?: unknown } | null };

export function assigneeOf(project: unknown): string | null {
  const id = (project as AnyProject | null)?.ownerUserId;
  return typeof id === 'string' && id.trim() !== '' ? id.trim() : null;
}

/** 中止の年月。中止していない施策は null */
export function stopYmOf(project: unknown): string | null {
  const life = (project as AnyProject | null)?.lifecycle;
  if (!life || life.status !== 'STOPPED') return null;
  const at = String(life.stoppedAt ?? life.changedAt ?? '');
  const m = /^(\d{4})-(\d{2})/.exec(at);
  return m ? `${m[1]}-${m[2]}` : null;
}

export type PlanPeriod = { startYm: string; endYm: string };

/** 計画の期間（対象期間）。計画が無い・読めないときは null */
export function periodOf(aiDraft: unknown): PlanPeriod | null {
  const draft = aiDraft as { plan?: { period?: { startYm?: unknown; endYm?: unknown } } } | null;
  const p = draft?.plan?.period ?? (draft as { period?: { startYm?: unknown; endYm?: unknown } } | null)?.period;
  const startYm = typeof p?.startYm === 'string' ? p.startYm : '';
  const endYm = typeof p?.endYm === 'string' ? p.endYm : '';
  return /^\d{4}-\d{2}$/.test(startYm) && /^\d{4}-\d{2}$/.test(endYm) ? { startYm, endYm } : null;
}

export type YearResolution =
  | { ok: true; ym: string }
  | { ok: false; reason: 'no-period' | 'outside' | 'ambiguous'; years: number[]; period: PlanPeriod | null };

/** 指示の年（西暦・相対）、または対象期間から、対象年月を一つに決める。決まらなければ理由と候補の年を返す */
export function resolveActualYm(args: {
  month: number;
  year: { absolute: number } | { offset: number } | null;
  currentYear: number;
  period: PlanPeriod | null;
}): YearResolution {
  const mm = String(args.month).padStart(2, '0');
  if (args.year) {
    const y = 'absolute' in args.year ? args.year.absolute : args.currentYear + args.year.offset;
    return { ok: true, ym: `${y}-${mm}` };
  }
  if (!args.period) return { ok: false, reason: 'no-period', years: [], period: null };
  const years: number[] = [];
  for (let y = Number(args.period.startYm.slice(0, 4)) - 1; y <= Number(args.period.endYm.slice(0, 4)) + 1; y++) {
    const ym = `${y}-${mm}`;
    if (ym >= args.period.startYm && ym <= args.period.endYm) years.push(y);
  }
  if (years.length === 1) return { ok: true, ym: `${years[0]}-${mm}` };
  return { ok: false, reason: years.length === 0 ? 'outside' : 'ambiguous', years, period: args.period };
}

export function periodLabelOf(period: PlanPeriod): string {
  const f = (ym: string) => `${Number(ym.slice(0, 4))}年${Number(ym.slice(5, 7))}月`;
  return `${f(period.startYm)}〜${f(period.endYm)}`;
}

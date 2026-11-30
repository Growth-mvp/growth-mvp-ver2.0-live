import type { PersistResult } from '@/lib/stage4/plan/persistDraft';
import type { FinanceAnswersByKind, FinanceDraftKind, FinanceSaveStep } from '@/lib/stage4/planView/financeBridge';
import { newInvestmentRow, type InvestmentRowDraft } from '@/lib/stage4/planView/investmentRows';
import type { FinanceEffect } from '@/types/strategy';
import { entryFromDraft, isSaving, saveBarOf, type PlanDocEntry } from './planDocEntry';
import {
  createSaveGate,
  financeAnswersLeftAfterSave,
  runPlanSave,
  type PlanSaveDeps,
  type WriteResult,
} from './planSaveRun';

const LABEL: Record<FinanceDraftKind, string> = { REVENUE_UP: '売上増加', COST_REDUCTION: 'コスト削減', COST_INCREASE: '追加費用' };
const OK: WriteResult = { ok: true };
const fail = (message: string): WriteResult => ({ ok: false, message });

function fixture(over: Partial<PlanDocEntry> = {}): PlanDocEntry {
  const e = entryFromDraft({ rawOutput: '{}' });
  return {
    ...e,
    stored: { version: 1, base: {} as never, adopted: false },
    plan: { ...e.plan, committed: { title: '修正した本文' } as never, adopted: false },
    ...over,
  };
}

const completeRow = (id: string, name = '検査装置'): InvestmentRowDraft => ({
  ...newInvestmentRow(id, 'CAPEX'),
  name,
  amount: '1000000',
  recurrence: 'ONE_TIME',
  paymentYm: '2027-03',
});

const incompleteRow = (id: string): InvestmentRowDraft => ({ ...newInvestmentRow(id, 'OPEX'), name: '' });

const stepsFor = (answers: FinanceAnswersByKind): FinanceSaveStep[] =>
  (Object.keys(answers) as FinanceDraftKind[]).map((kind) => ({ kind, action: 'SAVE_DRAFT', candidate: { kind } as FinanceEffect }));

const bodySaved = (base: unknown, mergedFromRemote = false): PersistResult => ({
  status: 'SAVED',
  stored: { version: 2, base: base as never, adopted: false },
  record: { version: 2, userEdits: base, adopted: false, status: 'DRAFT' } as never,
  userEdits: base as never,
  adopted: false,
  mergedFromRemote,
});

function setup(
  entry: PlanDocEntry,
  opts: {
    body?: (snap: PlanDocEntry, store: { state: PlanDocEntry }) => Promise<PersistResult>;
    finance?: (step: FinanceSaveStep) => Promise<WriteResult>;
    investments?: (records: unknown[], removeIds: string[]) => Promise<WriteResult>;
  } = {},
) {
  const store = { state: entry };
  const log = {
    body: 0,
    finance: [] as FinanceDraftKind[],
    investments: [] as Array<{ names: string[]; removeIds: string[] }>,
    barDuringWrites: [] as string[],
  };
  const deps: PlanSaveDeps = {
    updateEntry: (_key, fn) => {
      store.state = fn(store.state);
    },
    persistBody: (snap) => {
      log.body += 1;
      return opts.body ? opts.body(snap, store) : Promise.resolve(bodySaved(snap.plan.committed));
    },
    financeSteps: stepsFor,
    writeFinance: (step) => {
      log.finance.push(step.kind);
      log.barDuringWrites.push(saveBarOf(store.state).tone);
      return opts.finance ? opts.finance(step) : Promise.resolve(OK);
    },
    financeLabelOf: (kind) => LABEL[kind],
    writeInvestments: (records, removeIds) => {
      log.investments.push({ names: records.map((r) => (r as { name: string }).name), removeIds });
      log.barDuringWrites.push(saveBarOf(store.state).tone);
      return opts.investments ? opts.investments(records, removeIds) : Promise.resolve(OK);
    },
  };
  const run = (snapshot: PlanDocEntry = store.state) => runPlanSave({ key: 'k', snapshot, deps });
  return { store, log, run };
}

describe('「計画を保存」：本文・財務効果・投資額の順に保存する', () => {
  it('①本文・財務効果・投資額がすべて正常に保存されたときだけ、保存済みと表示する', async () => {
    const entry = fixture({
      finance: { REVENUE_UP: { directAmountYen: 1_000_000 } },
      investments: [completeRow('a')],
    });
    const { store, log, run } = setup(entry);
    const outcome = await run();
    expect(outcome).toEqual({ status: 'DONE' });
    expect(log.body).toBe(1);
    expect(log.finance).toEqual(['REVENUE_UP']);
    expect(log.investments).toEqual([{ names: ['検査装置'], removeIds: [] }]);
    expect(store.state.finance).toEqual({});
    expect(store.state.investments).toEqual([]);
    expect(saveBarOf(store.state)).toEqual(expect.objectContaining({ tone: 'ok', text: '保存済み' }));
  });

  it('②すべての保存が終わるまで保存中と表示し続け、本文だけ終わった時点では保存済みと出さない', async () => {
    const entry = fixture({ finance: { REVENUE_UP: { directAmountYen: 1 } }, investments: [completeRow('a')] });
    const { store, log, run } = setup(entry);
    await run();
    expect(log.barDuringWrites).toEqual(['busy', 'busy']);
    expect(isSaving(store.state)).toBe(false);
  });

  it('⑥保存中の保存状態は、本文の保存中も「保存中」を出し続ける（保存中の判定が立つ）', async () => {
    let during: boolean | null = null;
    const entry = fixture();
    const { store, run } = setup(entry, {
      body: async (snap) => {
        during = isSaving(store.state);
        return bodySaved(snap.plan.committed);
      },
    });
    await run();
    expect(during).toBe(true);
  });

  it('保存する内容が無ければ、何も書き込まない', async () => {
    const entry = fixture({ stored: { version: 1, base: { title: '修正した本文' } as never, adopted: false } });
    const { log, run } = setup(entry);
    expect(await run()).toEqual({ status: 'NOTHING' });
    expect(log.body).toBe(0);
    expect(log.finance).toEqual([]);
    expect(log.investments).toEqual([]);
  });
});

describe('一部の保存に失敗したとき', () => {
  it('③財務効果だけ失敗したら、本文と投資額は保存したまま、失敗した入力を残して未保存を示す', async () => {
    const entry = fixture({
      finance: { REVENUE_UP: { directAmountYen: 1 }, COST_REDUCTION: { directAmountYen: 2 } },
      investments: [completeRow('a')],
    });
    const { store, log, run } = setup(entry, {
      finance: async (step) => (step.kind === 'COST_REDUCTION' ? fail('財務効果の保存に失敗しました') : OK),
    });
    const outcome = await run();
    expect(outcome.status).toBe('PARTIAL');
    expect(log.investments).toHaveLength(1);
    expect(store.state.finance).toEqual({ COST_REDUCTION: { directAmountYen: 2 } });
    const bar = saveBarOf(store.state);
    expect(bar.tone).toBe('warn');
    expect(bar.text).toBe('計画書は保存しました。財務効果に未保存の項目があります。');
    expect(bar.failed).toEqual([{ area: '財務効果', item: 'コスト削減', reason: '財務効果の保存に失敗しました' }]);
    expect(store.state.stored).not.toBeNull();
  });

  it('④投資額だけ失敗したら、行を残し、財務効果は保存済みのまま示す', async () => {
    const entry = fixture({ finance: { REVENUE_UP: { directAmountYen: 1 } }, investments: [completeRow('a')] });
    const { store, run } = setup(entry, { investments: async () => fail('投資・追加費用の保存に失敗しました') });
    const outcome = await run();
    expect(outcome.status).toBe('PARTIAL');
    expect(store.state.investments).toHaveLength(1);
    expect(store.state.finance).toEqual({});
    const bar = saveBarOf(store.state);
    expect(bar.text).toBe('計画書は保存しました。投資・追加費用に未保存の項目があります。');
    expect(bar.failed).toEqual([{ area: '投資・追加費用', item: '検査装置', reason: '投資・追加費用の保存に失敗しました' }]);
  });

  it('未入力の投資行は保存せず、その理由を示す', async () => {
    const entry = fixture({ investments: [incompleteRow('x')] });
    const { store, log, run } = setup(entry);
    expect(await run()).toEqual(expect.objectContaining({ status: 'PARTIAL' }));
    expect(log.investments).toEqual([]);
    expect(saveBarOf(store.state).failed[0]).toEqual(expect.objectContaining({ area: '投資・追加費用', item: '（名称未入力）' }));
  });

  it('財務効果が途中で止まったら、残りの種類は保存せず、保存できなかった項目として残す', async () => {
    const entry = fixture({ finance: { REVENUE_UP: { directAmountYen: 1 }, COST_REDUCTION: { directAmountYen: 2 } } });
    const { store, log, run } = setup(entry, { finance: async () => fail('書けませんでした') });
    await run();
    expect(log.finance).toEqual(['REVENUE_UP']);
    expect(saveBarOf(store.state).failed.map((f) => f.item)).toEqual(['売上増加', 'コスト削減']);
    expect(store.state.finance).toEqual({ REVENUE_UP: { directAmountYen: 1 }, COST_REDUCTION: { directAmountYen: 2 } });
  });

  it('⑤再保存では、保存に成功した財務効果を再保存せず、残った失敗分だけ保存する', async () => {
    const entry = fixture({
      finance: { REVENUE_UP: { directAmountYen: 1 }, COST_REDUCTION: { directAmountYen: 2 } },
    });
    const first = setup(entry, { finance: async (step) => (step.kind === 'COST_REDUCTION' ? fail('x') : OK) });
    await first.run();
    expect(first.store.state.finance).toEqual({ COST_REDUCTION: { directAmountYen: 2 } });

    const second = setup(first.store.state);
    await second.run();
    expect(second.log.body).toBe(0);
    expect(second.log.finance).toEqual(['COST_REDUCTION']);
    expect(saveBarOf(second.store.state).tone).toBe('ok');
  });
});

describe('競合と入力の保護', () => {
  it('⑨本文が競合したら、財務効果と投資額には書き込まず、既存のデータを守る', async () => {
    const entry = fixture({ finance: { REVENUE_UP: { directAmountYen: 1 } }, investments: [completeRow('a')] });
    const { store, log, run } = setup(entry, {
      body: async () => ({
        status: 'CONFLICT',
        conflicts: ['title'],
        remote: {} as never,
        local: {} as never,
        adopted: false,
      }),
    });
    expect(await run()).toEqual({ status: 'BODY_FAILED' });
    expect(log.finance).toEqual([]);
    expect(log.investments).toEqual([]);
    expect(store.state.save.status).toBe('CONFLICT');
    expect(store.state.saveRun).toBeNull();
    expect(store.state.finance).toEqual({ REVENUE_UP: { directAmountYen: 1 } });
    expect(store.state.investments).toHaveLength(1);
  });

  it('⑥保存中に入力された本文・財務効果・投資額は、上書き・消去しない', async () => {
    const typedRow = completeRow('typed', '保存中に追加した装置');
    const entry = fixture({ finance: { REVENUE_UP: { directAmountYen: 1 } } });
    const { store, run } = setup(entry, {
      body: async (snap, s) => {
        // 保存の途中で利用者が続けて入力した内容（参照が変わるもの）
        s.state = {
          ...s.state,
          finance: { ...(s.state.finance ?? {}), REVENUE_UP: { directAmountYen: 9 } },
          investments: [...(s.state.investments ?? []), typedRow],
          plan: { ...s.state.plan, committed: { title: '保存中に直した本文' } as never },
        };
        return bodySaved({ title: '他の人の本文' }, true);
      },
    });
    await run();
    expect(store.state.finance).toEqual({ REVENUE_UP: { directAmountYen: 9 } });
    expect(store.state.investments).toEqual([typedRow]);
    expect(store.state.plan.committed).toEqual({ title: '保存中に直した本文' });
    expect(saveBarOf(store.state).tone).toBe('warn');
  });
});

describe('保存中の印と入力の残し方', () => {
  it('⑤同じ計画の保存は、保存中の間に二重に開始できない', () => {
    const gate = createSaveGate();
    expect(gate.enter('a')).toBe(true);
    expect(gate.enter('a')).toBe(false);
    expect(gate.busy('a')).toBe(true);
    gate.leave('a');
    expect(gate.busy('a')).toBe(false);
    expect(gate.enter('a')).toBe(true);
  });

  it('⑧保存中の印は、保存中の計画だけに立つ（別の計画の操作は止めない）', () => {
    const gate = createSaveGate();
    gate.enter('a');
    expect(gate.busy('b')).toBe(false);
  });

  it('財務効果の入力は、保存された種類だけ消し、保存後に書き換えられた入力は残す', () => {
    const before: FinanceAnswersByKind = { REVENUE_UP: { directAmountYen: 1 }, COST_REDUCTION: { directAmountYen: 2 } };
    const current: FinanceAnswersByKind = { REVENUE_UP: before.REVENUE_UP, COST_REDUCTION: { directAmountYen: 5 } };
    expect(financeAnswersLeftAfterSave(current, before, new Set())).toEqual({ COST_REDUCTION: { directAmountYen: 5 } });
    expect(financeAnswersLeftAfterSave(current, before, new Set<FinanceDraftKind>(['REVENUE_UP']))).toEqual({
      REVENUE_UP: before.REVENUE_UP,
      COST_REDUCTION: { directAmountYen: 5 },
    });
  });
});

describe('保存操作バーの表示', () => {
  it('保存中・競合・権限なし・未保存・未保存の修正を、それぞれ区別して示す', () => {
    expect(saveBarOf(fixture({ saveRun: { status: 'SAVING' } })).text).toBe('保存中…（完了するまでお待ちください）');
    expect(saveBarOf(fixture({ save: { status: 'CONFLICT', conflicts: [], remote: {} as never, local: {} as never, picks: {} } })).tone).toBe('error');
    expect(saveBarOf(fixture({ save: { status: 'DENIED' } })).text).toBe('この計画を保存する権限がありません。');
    expect(saveBarOf(fixture({ stored: null })).text).toBe('未保存（「計画を保存」で保存します）');
    expect(saveBarOf(fixture()).text).toBe('未保存の修正があります。「計画を保存」を押してください。');
  });

  it('未保存の入力が残っていなければ、保存操作の失敗の記録があっても保存済みとして扱う', () => {
    const entry = fixture({
      stored: { version: 2, base: { title: '修正した本文' } as never, adopted: false },
      saveRun: { status: 'PARTIAL', failed: [{ area: '財務効果', item: '売上増加', reason: 'x' }] },
    });
    expect(saveBarOf(entry).tone).toBe('ok');
  });
});

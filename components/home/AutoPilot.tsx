'use client';

import { z, ZodError } from 'zod';
import { useEffect, useRef, useState } from 'react';
import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';
import { checkpointSchema, DEPARTMENT_QUESTIONS, projectId, publicFinanceIndicators, snapshotSchema, type Checkpoint, type ExecutionDraft } from '@/lib/autopilot/schema';
import { applyStage1Inputs } from '@/lib/autopilot/applyStage1';
import { runDraft, type Progress } from '@/lib/autopilot/run';
import { useUserStore } from '@/store/userStore';
import { useStrategyStore } from '@/store/strategyStore';
import Link from 'next/link';
import { supabase } from '@/utils/supabase/client';

const STAGES = ['企業価値分析', '全社戦略', '部門戦略', '実行計画'];
const money = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 3 });
const formatAmount = (value: number | null) => value === null ? '未確認' : money.format(value);

export default function AutoPilot() {
  const companyId = useUserStore((state) => state.companyId);
  const userId = useUserStore((state) => state.user?.id);
  const role = useUserStore((state) => state.role);
  const verified = useUserStore((state) => state.membershipVerified);
  const strategyId = useStrategyStore((state) => state.strategyId);
  const strategyCompany = useStrategyStore((state) => state.companyId);
  if (process.env.NEXT_PUBLIC_AUTOPILOT_ENABLED !== 'true' || !verified || !companyId || !userId ||
      !strategyId || strategyCompany !== companyId || (role !== 'admin' && role !== 'manager')) return null;
  const scopeKey = `growth-shift:autopilot:v6:${userId}:${companyId}:${strategyId}`;
  return <DraftPanel key={scopeKey} scopeKey={scopeKey} companyId={companyId} strategyId={strategyId} userId={userId} />;
}

function DraftPanel({ scopeKey, companyId, strategyId, userId }: {
  scopeKey: string; companyId: string; strategyId: string; userId: string;
}) {
  const [draft, setDraft] = useState<Checkpoint>();
  const [progress, setProgress] = useState<Progress>();
  const [message, setMessage] = useState('');
  const [stage1Applied, setStage1Applied] = useState(false);
  const [sourceChanged, setSourceChanged] = useState(false);
  const requestInFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(scopeKey);
      const checkpoint = raw && checkpointSchema.safeParse(JSON.parse(raw));
      if (checkpoint && checkpoint.success) setDraft(checkpoint.data);
    } catch {
      // A restricted browser still supports an in-memory draft.
    }
    return () => requestInFlight.current?.abort();
  }, [scopeKey]);

  const save = (checkpoint?: Checkpoint) => {
    setDraft(checkpoint);
    try {
      if (checkpoint) window.sessionStorage.setItem(scopeKey, JSON.stringify(checkpoint));
      else window.sessionStorage.removeItem(scopeKey);
    } catch {
      // Storage may be unavailable or full. Keep the working draft in memory.
    }
  };

  async function start(continueDraft: boolean) {
    if (requestInFlight.current) return;
    const controller = new AbortController();
    requestInFlight.current = controller;
    setMessage('');
    setStage1Applied(false);
    setSourceChanged(false);
    if (!continueDraft) save();

    try {
      const scope = { companyId, strategyId };
      const request: Parameters<typeof runDraft>[0]['request'] = async (body) => {
        controller.signal.throwIfAborted();
        const { data } = await supabase.auth.getSession();
        if (!data.session || data.session.user.id !== userId) throw new Error('再ログインしてください。');
        if (useUserStore.getState().companyId !== companyId || useStrategyStore.getState().strategyId !== strategyId) {
          throw new Error('選択中の会社または戦略が変わりました。');
        }
        const response = await fetch('/api/autopilot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
          body: JSON.stringify(body),
          signal: controller.signal,
          cache: 'no-store',
        });
        const payload = await response.json().catch(() => null);
        controller.signal.throwIfAborted();
        if (!response.ok) {
          if (payload?.code === 'SOURCE_CHANGED' || payload?.code === 'STAGE1_INCOMPLETE') setSourceChanged(true);
          throw new Error(response.status === 429
            ? '呼び出し上限に達しました。時間をおいて再開してください。'
            : payload?.error ?? '作成を続けられませんでした。');
        }
        return payload;
      };
      const currentStage1 = () => {
        controller.signal.throwIfAborted();
        const user = useUserStore.getState();
        const current = useStrategyStore.getState();
        if (!user.membershipVerified || (user.role !== 'admin' && user.role !== 'manager') ||
            user.user?.id !== userId || user.companyId !== companyId ||
            current.companyId !== companyId || current.strategyId !== strategyId) {
          throw new Error('選択中の会社、戦略または編集権限が変わりました。');
        }
        return current;
      };
      await runDraft({
        scope,
        initial: continueDraft ? draft : undefined,
        checkpoint: save,
        progress: setProgress,
        request,
        prepareStage1: async (snapshot) => {
          const saveStage1 = async (reason: 'stage1:autopilot-public-input' | 'stage1:autopilot-financial-issue') => {
            const saved = await currentStage1().saveStrategyData(
              reason === 'stage1:autopilot-financial-issue' ? { reason, conflictRetry: false } : { reason },
            );
            if (!saved.ok) {
              setSourceChanged(true);
              throw new Error('STAGE1を保存できませんでした。内容を確認して「全体保存」をお試しください。');
            }
            const response = await request({ ...scope, step: 'stage1', checkOnly: true });
            const checked = z.object({ snapshot: snapshotSchema }).parse(response).snapshot;
            return { ...checked, publicData: snapshot.publicData };
          };
          const current = currentStage1();
          const hadUnsavedChanges = current.dirty;
          const applied = applyStage1Inputs(current, snapshot);
          if (applied === 'source_changed') {
            setSourceChanged(true);
            throw new Error('会社情報が変わったため、STAGE1の入力を見送りました。再実行してください。');
          }
          let checked = snapshot;
          if (applied === 'applied') {
            setStage1Applied(true);
            if (hadUnsavedChanges) {
              setSourceChanged(true);
              throw new Error('STAGE1の空欄に入力しました。他の編集と一緒に「全体保存」し、再実行してください。');
            }
            checked = await saveStage1('stage1:autopilot-public-input');
          }
          const issue = checked.suggestedFinancialIssue;
          if (!issue) return checked;

          const state = currentStage1();
          if (state.dirty || (checked.baseRevision !== undefined && state.revision !== checked.baseRevision)) {
            setSourceChanged(true);
            throw new Error('STAGE1に別の編集があります。入力を保存または再読み込みしてから再実行してください。');
          }
          const existing = state.stage1Issues ?? [];
          if (existing.length >= 5) return checked;
          state.setStage1Issues([...existing, issue]);
          setStage1Applied(true);
          return saveStage1('stage1:autopilot-financial-issue');
        },
      });
    } catch (error) {
      if (controller.signal.aborted) setMessage('作成を中断しました。');
      else setMessage(error instanceof ZodError ? '生成結果を確認できませんでした。再開してください。' :
        error instanceof Error ? error.message : 'たたき台の作成を続けられませんでした。');
    } finally {
      if (requestInFlight.current === controller) {
        requestInFlight.current = null;
        setProgress(undefined);
      }
    }
  }

  const blockers = draft?.snapshot.stage1Blockers ?? [];
  const complete = !blockers.length && !!draft?.departments && draft.plans.length === draft.departments.departments.length;
  return (
    <section aria-labelledby="autopilot-title" className="mx-auto max-w-4xl rounded-2xl border border-zinc-200 bg-white p-5 text-zinc-900 dark:border-zinc-800 dark:bg-neutral-950 dark:text-neutral-100 sm:p-6">
      <h2 id="autopilot-title" className="text-lg font-semibold">AutoPilot</h2>
      <p className="mb-4 mt-1 text-sm text-zinc-600 dark:text-neutral-400">
        公開資料でSTAGE1の空欄を補い、財務論点を整理してからSTAGE2〜4のたたき台を作成します。
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {!progress && (!draft || complete || sourceChanged || blockers.length > 0) && (
          <button type="button" className="rounded-lg bg-[#30569e] px-4 py-2 text-sm font-medium text-white" onClick={() => void start(false)}>
            {blockers.length ? 'STAGE1を再確認する' : draft ? '新しく作成する' : 'AutoPilotで一括作成'}
          </button>
        )}
        {!progress && draft && !complete && !sourceChanged && !blockers.length && (
          <button type="button" className="rounded-lg bg-[#30569e] px-4 py-2 text-sm font-medium text-white" onClick={() => void start(true)}>続きから再開する</button>
        )}
        {progress && (
          <button type="button" className="rounded-lg border px-4 py-2 text-sm" onClick={() => requestInFlight.current?.abort()}>中断する</button>
        )}
        <p role="status" className="text-sm">
          {progress
            ? progress.stage === 1 ? '会社情報・公開資料・財務論点を確認中' : `STAGE${progress.stage} ${STAGES[progress.stage - 1]}を作成中${progress.total ? `（${progress.completed}/${progress.total}件完了）` : ''}`
            : message || (complete ? 'STAGE1の入力と論点を確認し、STAGE2〜4のたたき台を作成しました。' : blockers.length ? 'STAGE1に確認が必要な項目があります。' : '')}
        </p>
      </div>
      {(stage1Applied || blockers.length > 0) && <Link href="/stage1" className="mt-2 inline-block text-sm text-blue-700 underline dark:text-blue-300">STAGE1の入力を確認する</Link>}
      {progress && <p className="mt-2 text-xs text-zinc-600 dark:text-neutral-400">作成が終わるまでこのタブを開いておいてください。</p>}
      {!progress && blockers.length > 0 && (
        <ul aria-label="STAGE1で確認が必要な項目" className="mt-2 list-disc space-y-1 pl-5 text-sm">
          {blockers.map((item) => <li key={item}>{item}</li>)}
        </ul>
      )}
      {draft && <DraftResults draft={draft} />}
    </section>
  );
}

function DraftResults({ draft }: { draft: Checkpoint }) {
  const { snapshot, strategy, departments, plans } = draft;
  const names = new Map(snapshot.departments.map((department) => [department.id, department.name]));
  const publicBusiness = snapshot.publicData?.business;
  const publicFinance = snapshot.publicData?.financials;
  const source = publicBusiness?.source;
  const actuals = snapshot.actuals.length ? snapshot.actuals : publicFinance?.actuals ?? [];
  const indicators = publicFinance && !snapshot.actuals.length ? publicFinanceIndicators(actuals) : snapshot.indicators;
  return (
    <div className="mt-5 space-y-3 border-t border-zinc-200 pt-4 text-sm dark:border-zinc-800">
      <p><strong>{snapshot.companyName}</strong> のたたき台。各案は確認・検討用です。</p>
      <details>
        <summary className="cursor-pointer font-medium">STAGE1　企業価値分析</summary>
        <div className="mt-2 space-y-2">
          {snapshot.business && <p>{snapshot.business}</p>}
          {publicBusiness && (
            <div>
              <p className="font-medium">公開資料からの事業情報</p>
              <p>{publicBusiness.text}</p>
              {source?.kind === 'WEB' && <a className="underline" href={source.url} target="_blank" rel="noreferrer">出典を見る</a>}
              {source?.kind === 'EDINET' && <p>出典　有価証券報告書（{source.periodEnd}、{source.docId}）</p>}
            </div>
          )}
          {actuals.length > 0 && (
            <table className="w-full text-left">
              <caption className="text-left">{snapshot.actuals.length ? '登録実績（百万円）' : 'EDINETの連結実績（百万円）'}</caption>
              <thead><tr><th scope="col">年度</th><th scope="col">売上高</th><th scope="col">営業利益</th></tr></thead>
              <tbody>{actuals.map((row, index) => (
                <tr key={`${row.year}-${index}`}><td>{row.year}</td><td>{formatAmount(row.revenueMJPY)}</td><td>{formatAmount(row.operatingIncomeMJPY)}</td></tr>
              ))}</tbody>
            </table>
          )}
          <p>営業利益率 {indicators.operatingMarginPct === null ? '未算定' : `${money.format(indicators.operatingMarginPct)}%`} ／ 売上高CAGR {indicators.revenueCagrPct === null ? '未算定' : `${money.format(indicators.revenueCagrPct)}%`} ／ ROIC {indicators.roicPct === null ? '未算定' : `${money.format(indicators.roicPct)}%`}</p>
          {publicFinance && !snapshot.actuals.length && <p>出典　有価証券報告書（{publicFinance.source.periodEnd}、{publicFinance.source.docId}）</p>}
          {snapshot.publicData?.reportableSegments && (
            <div>
              <p className="font-medium">有価証券報告書の報告セグメント</p>
              <p>{snapshot.publicData.reportableSegments.names.join('、')}</p>
              <p>出典　{snapshot.publicData.reportableSegments.source.periodEnd}（{snapshot.publicData.reportableSegments.source.docId}）</p>
            </div>
          )}
          {snapshot.publicData?.notices.map((notice) => <p key={notice}>{notice}</p>)}
          {snapshot.registeredIssues.length > 0 && (
            <div>
              <p className="font-medium">STAGE2に引き継ぐ論点</p>
              <ul className="list-disc pl-5">{snapshot.registeredIssues.map((issue, index) => (
                <li key={index}><strong>{issue.title}</strong><p>{issue.description}</p></li>
              ))}</ul>
            </div>
          )}
          {snapshot.missing.length > 0 && <ul className="list-disc pl-5">{snapshot.missing.map((item) => <li key={item}>{item}</li>)}</ul>}
        </div>
      </details>
      {strategy && (
        <details open>
          <summary className="cursor-pointer font-medium">STAGE2　全社戦略案</summary>
          <div className="mt-2 space-y-3">
            <p>{strategy.strategy}</p>
            <ol className="list-decimal space-y-2 pl-5">{strategy.priorities.map((issue, index) => (
              <li key={index}><strong>{issue.title}</strong><p>{issue.reason}</p><p>根拠　{issue.evidence}</p><p>要確認　{issue.uncertainty}</p></li>
            ))}</ol>
            <details>
              <summary className="cursor-pointer">SWOTと12問の仮回答</summary>
              <p>強み　{strategy.swot.strengths}</p><p>弱み　{strategy.swot.weaknesses}</p>
              <p>機会　{strategy.swot.opportunities}</p><p>脅威　{strategy.swot.threats}</p>
              <dl className="mt-2 space-y-2">{strategy.answers.map((answer, index) => (
                <div key={answer.id}><dt className="font-medium">{STAGE2_QUESTIONS_12[index].question}</dt><dd>{answer.answer}</dd></div>
              ))}</dl>
            </details>
          </div>
        </details>
      )}
      {departments && (
        <details>
          <summary className="cursor-pointer font-medium">STAGE3　部門戦略案</summary>
          <div className="mt-2 space-y-3">
            {departments.departments.map((department) => (
              <details key={department.departmentId}>
                <summary className="cursor-pointer">{names.get(department.departmentId)} ／ {department.project.title}</summary>
                <p>{department.role}</p><p>施策案の理由　{department.project.rationale}</p>
                <p>対応する全社課題　{strategy?.priorities[department.project.priorityIndex]?.title}</p>
                <p>KPI案　{department.project.kpi}</p>
                <dl className="mt-2 space-y-2">{department.answers.map((answer, index) => (
                  <div key={index}><dt className="font-medium">{DEPARTMENT_QUESTIONS[index]}</dt><dd>{answer}</dd></div>
                ))}</dl>
              </details>
            ))}
            {departments.coordination.map((item, index) => (
              <p key={index}><strong>{item.departmentIds.map((id) => names.get(id)).join('・')}</strong>　{item.decision}</p>
            ))}
          </div>
        </details>
      )}
      {plans.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">STAGE4　実行計画案（{plans.length}件）</summary>
          <div className="mt-2 space-y-2">{departments?.departments.map((department) => {
            const saved = plans.find((candidate) => candidate.projectId === projectId(department.departmentId));
            return saved && <PlanDetail key={saved.projectId} title={department.project.title}
              owner={`${names.get(department.departmentId)}の施策責任者（案）`} plan={saved.plan} />;
          })}</div>
        </details>
      )}
    </div>
  );
}

function PlanDetail({ title, owner, plan }: { title: string; owner: string; plan: ExecutionDraft }) {
  const amounts = [
    ['売上増加', plan.finance.revenueIncrease], ['費用削減', plan.finance.costSavings],
    ['設備投資', plan.finance.capex], ['運営費', plan.finance.opex],
  ] as const;
  return (
    <details>
      <summary className="cursor-pointer">{title}</summary>
      <div className="mt-2 space-y-2">
        <p>{plan.objective}</p>
        <p>担当案　{owner}</p>
        <p>KPI　{plan.kpi.label} ／ {plan.kpi.target === null ? '目標値は要確認' : `${money.format(plan.kpi.target)} ${plan.kpi.unit}`} ／ {plan.kpi.due}</p>
        <p>{plan.kpi.basis}</p>
        <ul className="list-disc pl-5">{plan.actions.map((item, index) => <li key={index}>{item.due}　{item.title}</li>)}</ul>
        <dl>{amounts.map(([label, effect]) => (
          <div key={label}><dt className="font-medium">{label}　{effect.amountMJPY === null ? '要確認' : `${formatAmount(effect.amountMJPY)}百万円（試算）`}</dt>
            <dd>{effect.period && `${effect.period} ／ `}{effect.basis}</dd></div>
        ))}</dl>
        <ul className="list-disc pl-5">{plan.confirmationItems.map((item, index) => <li key={index}>要確認　{item}</li>)}</ul>
      </div>
    </details>
  );
}

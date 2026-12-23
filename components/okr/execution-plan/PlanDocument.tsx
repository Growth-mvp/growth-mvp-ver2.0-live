'use client';

import { useContext, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { AutoResizeTextarea } from '@/components/ui/AutoResizeTextarea';
import { buildDocModel, type DocAction, type DocKpi, type DocModel, type Edits, type EditValue } from '@/lib/stage4/planView/documentModel';
import type { PlanMode } from '@/lib/stage4/planView/planState';
import { PLAN_ACTION_CSS, PLAN_DOC_CSS, PLAN_FINANCE_FOLD_CSS, PLAN_FINANCE_INPUT_CSS } from './planDocStyles';
import { ConsultEditingContext } from './planConsult';

type Mode = PlanMode;
type SetEdit = (key: string, value: EditValue) => void;
type EditableFn = (key: string, label: string, original: string) => {
  label: string;
  value: string;
  mode: Mode;
  onChange: (v: string) => void;
  fieldKey: string;
};

export type PlanDocumentProps = {
  bundle: unknown;
  /** 読み取り専用（保存済みの計画の表示など）。修正・採用の操作を出さない */
  readOnly?: boolean;
  /** 採用の欄を出すか（省略時は出す）。採用は保存を伴うため、保存できない文書では出さない */
  showAdoption?: boolean;
  /** 草案と採用・開始の記録が保存先（API）に残るか */
  persisted?: boolean;
  /** 保存済みの財務効果から作った「財務効果の算定」の文章。無ければ計画書の草案の文章を使う */
  financeLines?: DocModel['impact']['financeLines'];
  /** 第5章の下に出す財務効果の確認欄（STAGE6へ反映する操作）。計画書の保存状態とは別に扱う */
  financeSection?: ReactNode;
  /** 財務効果の状態の要約（未設定／未確認／確認済み）。閉じている見出しにも出す */
  financeSummary?: string;
  /** 文章をクリックして、そのまま利用者の修正として書く（修正の反映の操作は無い。保存は計画書の「計画を保存」） */
  directEdit?: boolean;
  onDirectChange?: (key: string, value: EditValue) => void;
  mode: Mode;
  committed: Edits;
  draft: Edits;
  adopted: boolean;
  adoptable: boolean;
  blockers: string[];
  notice: string | null;
  onEnterEdit: () => void;
  onApply: () => void;
  onDiscard: () => void;
  onDraftChange: (key: string, value: EditValue) => void;
  onAdopt: () => void;
  onUnadopt: () => void;
  onOpenStart: () => void;
  /* 計画書の下部に出す実行開始の操作（無ければ「実行を開始する」で開始画面へ進む） */
  startPanel?: ReactNode;
};

/* 文章の編集欄。編集できる箇所は常に分かる表示にし、枠の外へ移ったら閉じる（入力内容は残る） */
export function EditableBlock({
  label,
  value,
  mode,
  onChange,
  multiline = true,
  className = 'plan-p',
  fieldKey,
  alwaysOpen = false,
}: {
  label: string;
  value: string;
  mode: Mode;
  onChange: (v: string) => void;
  multiline?: boolean;
  className?: string;
  /** 計画書の項目のキー（相談文脈で保存状態を判定するため）。無ければ相談文脈へ報告しない */
  fieldKey?: string;
  /** まとめて編集の中では、閉じずに常に入力欄を出す */
  alwaysOpen?: boolean;
}) {
  const [openState, setOpenState] = useState(false);
  const open = alwaysOpen || openState;
  const reportEditing = useContext(ConsultEditingContext);
  const reportId = useId();
  /* 開いている間だけ、編集中の文章欄として相談文脈に知らせる（閉じたら外す） */
  useEffect(() => {
    if (!open || mode === 'read' || !fieldKey) return;
    reportEditing(reportId, { label, text: value, fieldKey });
    return () => reportEditing(reportId, null);
  }, [open, mode, fieldKey, label, value, reportEditing, reportId]);
  if (mode === 'read') {
    return <p className={className}>{value}</p>;
  }
  if (!open) {
    return (
      <button type="button" className="plan-edit-target" aria-label={`${label}を修正する`} onClick={() => setOpenState(true)}>
        <span className={className}>{value || '（記載なし）'}</span>
        <span className="plan-edit-icon" aria-hidden="true">✎</span>
      </button>
    );
  }
  const close = () => {
    if (!alwaysOpen) setOpenState(false);
  };
  const onKeyDown = (e: { key: string }) => {
    if (e.key === 'Escape') close();
  };
  if (multiline) {
    return (
      <div className="plan-edit-open">
        <AutoResizeTextarea
          aria-label={label}
          value={value}
          minRows={2}
          maxRows={14}
          autoFocus={!alwaysOpen}
          onBlur={close}
          onKeyDown={onKeyDown}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    );
  }
  return (
    <div className="plan-edit-open">
      <input
        aria-label={label}
        type="text"
        value={value}
        autoFocus={!alwaysOpen}
        onBlur={close}
        onKeyDown={onKeyDown}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function EditableMonth({
  label,
  value,
  monthValue,
  mode,
  onChange,
  alwaysOpen = false,
}: {
  label: string;
  value: string;
  /** 入力欄の年月（YYYY-MM）。表示文字列（判定時期などを含む）からは作らない */
  monthValue?: string;
  mode: Mode;
  onChange: (v: string) => void;
  alwaysOpen?: boolean;
}) {
  const [openState, setOpenState] = useState(false);
  const open = alwaysOpen || openState;
  if (mode === 'read') return <span>{value}</span>;
  if (!open) {
    return (
      <button type="button" className="plan-edit-target plan-edit-inline" aria-label={`${label}を修正する`} onClick={() => setOpenState(true)}>
        {value}
        <span className="plan-edit-icon" aria-hidden="true">✎</span>
      </button>
    );
  }
  return (
    <span className="plan-edit-open-inline">
      <input
        aria-label={label}
        type="month"
        value={monthValue ?? toMonthInput(value)}
        onBlur={() => {
          if (!alwaysOpen) setOpenState(false);
        }}
        onChange={(e) => onChange(e.target.value)}
      />
    </span>
  );
}

/* 表示の「2027年2月」と、入力の「2027-02」を相互に変換する */
function toMonthInput(ja: string): string {
  const m = /^(\d{4})年(\d{1,2})月$/.exec(ja);
  return m ? `${m[1]}-${String(Number(m[2])).padStart(2, '0')}` : '';
}

/* 実施事項1件。読むときはブロック、編集のときは「まとめて編集」で名称・内容・担当・期限・成果物・完了の条件を1か所で編集する */
function ActionBlock({ a, mode, editable, setEdit }: { a: DocAction; mode: Mode; editable: EditableFn; setEdit: SetEdit }) {
  const [editing, setEditing] = useState(false);
  const showEditor = mode === 'edit' && editing;
  return (
    <article className="plan-action" aria-label={`実施事項${a.no}`}>
      <div className="plan-action-head">
        <span className="plan-action-no">{a.no}</span>
        <strong className="plan-action-title">{a.title}</strong>
        <span className="plan-action-due">期限：{a.due}</span>
      </div>
      {!showEditor && (
        <dl className="plan-action-fields">
          <dt>主な実施内容</dt>
          <dd>{a.content}</dd>
          <dt>担当者</dt>
          <dd>{a.owner}</dd>
          <dt>成果物</dt>
          <dd>{a.deliverable ?? '記載なし（この草案には成果物の記載がありません）'}</dd>
          <dt>完了の条件</dt>
          <dd>{a.exitCondition ?? '記載なし（この草案には完了の条件の記載がありません）'}</dd>
          {a.stage && (
            <>
              <dt>収益化の段階</dt>
              <dd>{a.stage}</dd>
            </>
          )}
        </dl>
      )}
      {mode === 'edit' && (
        <button
          type="button"
          className="plan-edit-group-toggle"
          aria-expanded={editing}
          aria-label={`実施事項${a.no}をまとめて編集`}
          onClick={() => setEditing((v) => !v)}
        >
          {editing ? 'まとめて編集を閉じる' : 'この実施事項をまとめて編集'}
        </button>
      )}
      {showEditor && (
        <div className="plan-group-editor">
          <div className="plan-field">
            <span className="plan-field-label">実施事項名</span>
            <EditableBlock {...editable(a.titleKey, `実施事項${a.no}`, a.title)} multiline={false} alwaysOpen className="plan-strong" />
          </div>
          <div className="plan-field">
            <span className="plan-field-label">主な実施内容</span>
            <EditableBlock {...editable(a.contentKey, `実施事項${a.no}の主な内容`, a.content)} alwaysOpen />
          </div>
          <div className="plan-field-row">
            <div className="plan-field">
              <span className="plan-field-label">担当者</span>
              <EditableBlock {...editable(a.ownerKey, `実施事項${a.no}の担当`, a.owner)} multiline={false} alwaysOpen />
            </div>
            <div className="plan-field">
              <span className="plan-field-label">期限</span>
              <EditableMonth label={`実施事項${a.no}の期限`} value={a.due} mode={mode} onChange={(v) => setEdit(a.dueKey, v)} alwaysOpen />
            </div>
          </div>
          <div className="plan-field">
            <span className="plan-field-label">成果物</span>
            <EditableBlock {...editable(a.deliverableKey, `実施事項${a.no}の成果物`, a.deliverable ?? '')} alwaysOpen />
          </div>
          <div className="plan-field">
            <span className="plan-field-label">完了の条件</span>
            <EditableBlock {...editable(a.exitKey, `実施事項${a.no}の次に進める条件`, a.exitCondition ?? '')} alwaysOpen />
          </div>
          <div className="plan-field">
            <span className="plan-field-label">収益化の段階（該当する場合）</span>
            <EditableBlock {...editable(a.stageKey, `実施事項${a.no}の収益化の段階`, a.stage ?? '')} multiline={false} alwaysOpen />
          </div>
        </div>
      )}
    </article>
  );
}

/* KPI1件。一覧は1行で読み、編集のときは「編集」で名称・目標・単位・期限・担当を1か所で編集する */
function KpiRows({ k, mode, editable, setEdit }: { k: DocKpi; mode: Mode; editable: EditableFn; setEdit: SetEdit }) {
  const [editing, setEditing] = useState(false);
  const showEditor = mode === 'edit' && editing;
  return (
    <>
      <tr className={k.confirmed ? 'plan-kpi-confirmed' : undefined}>
        <td>
          {k.label}
          <span className="plan-tag">{k.statusLabel}</span>
          {k.stage3Changed && <span className="plan-tag plan-tag-hold">STAGE3から変更</span>}
          {k.stage3Reference && <div className="plan-note">{k.stage3Reference}</div>}
        </td>
        <td>{k.target}</td>
        <td>{k.due}</td>
        <td>{k.owner}</td>
        {mode === 'edit' && (
          <td className="plan-kpi-edit-cell">
            <button
              type="button"
              className="plan-edit-group-toggle"
              aria-expanded={editing}
              aria-label={`${k.label}をまとめて編集`}
              onClick={() => setEditing((v) => !v)}
            >
              {editing ? '閉じる' : '編集'}
            </button>
          </td>
        )}
      </tr>
      {showEditor && (
        <tr className="plan-kpi-editor">
          <td colSpan={5}>
            <div className="plan-group-editor">
              <div className="plan-field-row">
                <div className="plan-field">
                  <span className="plan-field-label">KPI名称</span>
                  {k.labelKey ? (
                    <EditableBlock {...editable(k.labelKey, `${k.label}の名称`, k.label)} multiline={false} alwaysOpen />
                  ) : (
                    <span>{k.label}</span>
                  )}
                </div>
                <div className="plan-field">
                  <span className="plan-field-label">目標値</span>
                  {k.targetKey ? (
                    <EditableBlock {...editable(k.targetKey, `${k.label}の目標`, k.target)} multiline={false} alwaysOpen />
                  ) : (
                    <span>{k.target}</span>
                  )}
                </div>
                <div className="plan-field">
                  <span className="plan-field-label">単位</span>
                  {k.unitKey ? (
                    <EditableBlock {...editable(k.unitKey, `${k.label}の単位`, k.unit ?? '')} multiline={false} alwaysOpen />
                  ) : (
                    <span>{k.unit ?? '未設定'}</span>
                  )}
                </div>
              </div>
              <div className="plan-field-row">
                <div className="plan-field">
                  <span className="plan-field-label">期限</span>
                  {k.dueKey ? (
                    <EditableMonth
                      label={`${k.label}の期限`}
                      value={k.due}
                      monthValue={k.dueMonth}
                      mode={mode}
                      onChange={(v) => setEdit(k.dueKey!, v)}
                      alwaysOpen
                    />
                  ) : (
                    <span>{k.due}</span>
                  )}
                </div>
                <div className="plan-field">
                  <span className="plan-field-label">担当者</span>
                  {k.ownerKey ? (
                    <EditableBlock {...editable(k.ownerKey, `${k.label}の担当`, k.owner === '未定' ? '' : k.owner)} multiline={false} alwaysOpen />
                  ) : (
                    <span>{k.owner}</span>
                  )}
                </div>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export default function PlanDocument(props: PlanDocumentProps) {
  const { bundle, committed, draft, adopted, adoptable, blockers, notice } = props;
  const readOnly = props.readOnly === true;
  const directEdit = props.directEdit === true && !readOnly;
  const mode: Mode = readOnly ? 'read' : directEdit ? 'edit' : props.mode;
  const edits = !directEdit && mode === 'edit' ? draft : committed;
  const financeLines = props.financeLines;
  const doc: DocModel = useMemo(() => {
    const built = buildDocModel(bundle, edits);
    return financeLines && financeLines.length > 0 ? { ...built, impact: { ...built.impact, financeLines } } : built;
  }, [bundle, edits, financeLines]);

  const setEdit: SetEdit = (key, value) => (directEdit ? props.onDirectChange?.(key, value) : props.onDraftChange(key, value));
  const editable: EditableFn = (key, label, original) => ({
    label,
    value: Object.prototype.hasOwnProperty.call(edits, key) ? String(edits[key] ?? '') : original,
    mode,
    onChange: (v: string) => setEdit(key, v),
    fieldKey: key,
  });

  const editCount = Object.keys(committed).length;
  const hasKpiEdit = mode === 'edit';

  return (
    <div className="plan-page">
      <style>{PLAN_DOC_CSS}</style>
      <style>{PLAN_FINANCE_FOLD_CSS}</style>
      <style>{PLAN_ACTION_CSS}</style>
      <style>{PLAN_FINANCE_INPUT_CSS}</style>
      {!readOnly && !directEdit && (
        <div className="plan-toolbar" role="toolbar" aria-label="計画書の操作">
          <div className="plan-toolbar-actions">
            {mode === 'read' ? (
              <button type="button" className="plan-btn-primary" onClick={props.onEnterEdit}>
                計画書を修正する
              </button>
            ) : (
              <>
                <span className="plan-edit-state">修正中：この画面の中だけで反映されます</span>
                <button type="button" className="plan-btn-primary" onClick={props.onApply}>
                  修正を反映する
                </button>
                <button type="button" className="plan-btn-quiet" onClick={props.onDiscard}>
                  修正をやめる
                </button>
              </>
            )}
          </div>
          {mode === 'read' && editCount > 0 && <div className="plan-edit-note">修正した箇所：{editCount} 件（修正しなかった箇所はそのままです）</div>}
          {notice && <div className="plan-edit-note" role="status">{notice}</div>}
        </div>
      )}

      <article className="plan-paper" aria-label="実行計画書">
        <header className="plan-paper-head">
          <div className="plan-kicker">実行計画書</div>
          <h1 className="plan-title">{doc.projectTitle}</h1>
          <table className="plan-basics">
            <tbody>
              <tr>
                <th>対象部門</th>
                <td>{doc.department}</td>
                <th>計画期間</th>
                <td>{doc.period}</td>
              </tr>
              <tr>
                <th>実行責任者</th>
                <td colSpan={3}>
                  {mode === 'edit' ? (
                    <EditableBlock
                      {...editable('responsible', '実行責任者', doc.responsible.raw)}
                      multiline={false}
                      className="plan-inline"
                    />
                  ) : (
                    <>
                      {doc.responsible.text}
                      {doc.responsible.provisional
                        ? <span className="plan-note"> AutoPilotが担当候補を仮置きしています。STAGE5で実際の担当者を確認・設定してください。</span>
                        : doc.responsible.candidate && <span className="plan-note"> （候補。実行開始前に確定します）</span>}
                    </>
                  )}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="plan-company">{doc.company}</p>
        </header>

        <section className="plan-section" aria-labelledby="sec1">
          <h2 id="sec1" className="plan-h2">
            <span className="plan-no">1</span> 目的・背景
          </h2>
          <h3 className="plan-h3">このプロジェクトに取り組む理由</h3>
          <EditableBlock {...editable(doc.purpose.reason.key, '取り組む理由', doc.purpose.reason.text)} />
          <h3 className="plan-h3">解決する顧客の課題</h3>
          <EditableBlock {...editable(doc.purpose.problem.key, '解決する顧客の課題', doc.purpose.problem.text)} />
          <h3 className="plan-h3">実現したい状態</h3>
          <EditableBlock {...editable(doc.purpose.state.key, '実現したい状態', doc.purpose.state.text)} />
          <h3 className="plan-h3">会社の戦略との関係</h3>
          <EditableBlock {...editable(doc.purpose.strategy.key, '会社の戦略との関係', doc.purpose.strategy.text)} />
        </section>

        <section className="plan-section" aria-labelledby="sec2">
          <h2 id="sec2" className="plan-h2">
            <span className="plan-no">2</span> 目標・期待成果
          </h2>
          <h3 className="plan-h3">顧客にとっての成果</h3>
          <EditableBlock {...editable(doc.goals.customerOutcome.key, '顧客が得る成果', doc.goals.customerOutcome.text)} />
          <h3 className="plan-h3">自社にとっての成果</h3>
          <EditableBlock {...editable(doc.impact.companyResult.key, '自社の売上・利益への貢献', doc.impact.companyResult.text)} />
          <h3 className="plan-h3">KPI・目標・期限・担当</h3>
          <table className="plan-table plan-kpi-table">
            <thead>
              <tr>
                <th>指標</th>
                <th>目標</th>
                <th>期限</th>
                <th>担当</th>
                {hasKpiEdit && <th className="plan-kpi-edit-head">編集</th>}
              </tr>
            </thead>
            <tbody>
              {doc.goals.kpis.map((k) => (
                <KpiRows key={k.label} k={k} mode={mode} editable={editable} setEdit={setEdit} />
              ))}
            </tbody>
          </table>
          <p className="plan-note">
            STAGE3由来のKPIの名称・単位・目標・期限・担当は、この画面で変更できます。変更した箇所には「STAGE3から変更」と表示し、元の値も示します。
          </p>
        </section>

        <section className="plan-section" aria-labelledby="sec3">
          <h2 id="sec3" className="plan-h2">
            <span className="plan-no">3</span> 具体的な実施事項
          </h2>
          <div className="plan-action-list">
            {doc.actions.map((a) => (
              <ActionBlock key={a.no} a={a} mode={mode} editable={editable} setEdit={setEdit} />
            ))}
          </div>
        </section>

        <section className="plan-section" aria-labelledby="sec4">
          <h2 id="sec4" className="plan-h2">
            <span className="plan-no">4</span> 推進体制
          </h2>
          <h3 className="plan-h3">実行責任者</h3>
          <p className="plan-p">{doc.responsible.text}</p>
          <h3 className="plan-h3">協力する部門と役割</h3>
          <ul className="plan-list">
            {doc.organization.roles.map((r, i) => (
              <li key={`${r.unit}-${i}`}>
                {mode === 'edit' ? (
                  <>
                    <EditableBlock {...editable(r.unitKey, `協力部門${i + 1}`, r.unit)} multiline={false} className="plan-inline plan-strong" />
                    ：
                    <EditableBlock {...editable(r.roleKey, `${r.unit}の役割`, r.role)} multiline={false} className="plan-inline" />
                  </>
                ) : (
                  <>
                    <strong>{r.unit}</strong>：{r.role}
                  </>
                )}
              </li>
            ))}
          </ul>
          <h3 className="plan-h3">主要な実施時期</h3>
          <ul className="plan-list">
            {doc.organization.schedule.map((s, i) => (
              <li key={`${s.when}-${i}`}>
                <strong>{s.when}</strong>：{s.what}
                <span className="plan-note">（担当：{s.who || '未定'}）</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="plan-section" aria-labelledby="sec5">
          <h2 id="sec5" className="plan-h2">
            <span className="plan-no">5</span> 財務効果・必要投資額
          </h2>
          {props.financeSection && (
            <details className="plan-finance">
              <summary className="plan-finance-summary">
                <span className="plan-finance-title">財務効果を設定する（STAGE6へ反映）</span>
                {props.financeSummary && <span className="plan-finance-status">{props.financeSummary}</span>}
              </summary>
              <div className="plan-finance-body">{props.financeSection}</div>
            </details>
          )}
          {doc.impact.financeLines.length > 0 && (
            <details className="plan-finance-basis">
              <summary className="plan-finance-basis-summary">算定根拠・詳細を見る</summary>
              <ul className="plan-list">
                {doc.impact.financeLines.map((f) => (
                  <li key={f.label}>
                    <span className={`plan-fin plan-fin-${f.status === 'NOT_CALCULATED' ? 'none' : 'some'}`}>
                      {f.status === 'NOT_CALCULATED' ? '未算定／未確認' : f.status === 'CONFIRMED' ? 'STAGE6に反映' : '参考試算（未反映）'}
                    </span>{' '}
                    <strong>{f.label}</strong>：{f.status === 'NOT_CALCULATED' ? f.text : (f.basis || '算定根拠は未入力です')}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>

        <section className="plan-section" aria-labelledby="sec6">
          <h2 id="sec6" className="plan-h2">
            <span className="plan-no">6</span> 実行前の確認・リスク
          </h2>
          <h3 className="plan-h3">実行前に確認する事項</h3>
          {doc.organization.beforeStart.length > 0 ? (
            <ul className="plan-list">
              {doc.organization.beforeStart.map((t) => (
                <li key={`pre-${t.key}`}>{t.title}</li>
              ))}
            </ul>
          ) : (
            <p className="plan-note">実行前に確認する事項は登録されていません。</p>
          )}
          <h3 className="plan-h3">重要なリスクと対策</h3>
          {doc.impact.risks.length > 0 ? (
            <table className="plan-table plan-risk-table">
              <thead>
                <tr>
                  <th>リスク</th>
                  <th>対策</th>
                  <th>確認時期</th>
                </tr>
              </thead>
              <tbody>
                {doc.impact.risks.map((r, i) => (
                  <tr key={`risk-${i}`}>
                    {mode === 'edit' ? (
                      <td>
                        <EditableBlock {...editable(r.riskKey, `リスク${i + 1}の内容`, r.risk)} />
                      </td>
                    ) : (
                      <td>{r.risk}</td>
                    )}
                    <td>
                      {mode === 'edit' ? (
                        <EditableBlock {...editable(r.countermeasureKey, `リスク${i + 1}の対策`, r.countermeasure)} className="plan-inline" />
                      ) : (
                        r.countermeasure
                      )}
                    </td>
                    <td>
                      {mode === 'edit' ? (
                        <EditableMonth label={`リスク${i + 1}の確認時期`} value={r.by} mode={mode} onChange={(v) => setEdit(r.byKey, v)} />
                      ) : (
                        r.by
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="plan-note">重要なリスクは登録されていません。</p>
          )}
          <h3 className="plan-h3">法令・規制・安全上の確認事項</h3>
          <p className="plan-p">
            {doc.impact.regulatory.length > 0
              ? '次の事項は、実行を開始する前に、確認者と確認日を記録して確認します。確認していない段階では、実行を開始しません。'
              : 'この計画に、規制・安全に関する確認事項はありません。'}
          </p>
          {doc.impact.regulatory.length > 0 && (
            <ul className="plan-list">
              {doc.impact.regulatory.map((t) => (
                <li key={`reg-${t.key}`}>{t.title}</li>
              ))}
            </ul>
          )}
        </section>

        <details className="plan-supplement">
          <summary>補足情報（根拠・確定情報）</summary>
          <div className="plan-supplement-body">
            <h4 className="plan-h4">STAGE3で確定した目標</h4>
            <ul className="plan-list">
              {doc.goals.kpis
                .filter((k) => k.confirmed)
                .map((k) => (
                  <li key={`c-${k.label}`}>
                    {k.label}：目標 {k.target}、期限 {k.due}、担当 {k.owner}
                  </li>
                ))}
            </ul>
            {doc.supplement.stage3Notes.length > 0 && (
              <>
                <h4 className="plan-h4">STAGE3で確定した目標についての注意</h4>
                <ul className="plan-list">
                  {doc.supplement.stage3Notes.map((n, i) => (
                    <li key={`n-${i}`}>{n}</li>
                  ))}
                </ul>
              </>
            )}
            <h4 className="plan-h4">この計画の根拠（入力情報）</h4>
            <ul className="plan-list plan-evidence">
              {doc.supplement.evidence.map((e, i) => (
                <li key={`e-${i}`}>
                  <span className="plan-evidence-label">{e.label}</span>：{e.text}
                </li>
              ))}
            </ul>
          </div>
        </details>
        <footer className="plan-paper-foot">
          作成：AIによる草案を基に、担当者が確認・修正します。 ／{' '}
          {props.persisted ? '修正は「計画を保存」で保存されます' : '開発用の画面内での操作のため、保存されません'}
        </footer>
      </article>

      {!readOnly && directEdit && (
        <section className="plan-next" aria-label="実行開始へ進む">
          {props.startPanel ?? (
            <div className="plan-next-actions">
              <button type="button" className="plan-btn-primary" onClick={props.onOpenStart}>
                実行を開始する
              </button>
            </div>
          )}
        </section>
      )}
      {!readOnly && !directEdit && props.showAdoption !== false && (
        <section className="plan-next" aria-label="計画案の採用">
          <h2 className="plan-h3">計画書の採用</h2>
          {mode === 'edit' ? (
            <p className="plan-note">修正を反映してから、採用できます。</p>
          ) : adopted ? (
            <p className="plan-p">
              採用済み
              <button type="button" className="plan-btn-quiet" onClick={props.onUnadopt}>
                採用を取り消す
              </button>
            </p>
          ) : (
            <button type="button" className="plan-btn-quiet" onClick={props.onAdopt} disabled={!adoptable}>
              この計画書を採用（採用のみ）
            </button>
          )}
          <p className="plan-note">未確認の事項があっても採用できます。実行の開始は、別の操作で確認します。</p>
          {!adoptable && blockers.length > 0 && (
            <ul className="plan-list">
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          )}
          <div className="plan-next-actions">
            <button type="button" className="plan-btn-primary" onClick={props.onOpenStart}>
              実行開始の確認へ進む
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

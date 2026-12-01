/* AI経営コンサルタントの自律伴走：次の一歩（操作・進行）を、保存済みデータから決定的に判定する。
 * AIは使わない（経営上の助言は companionMilestones が節目で別に扱う）。
 * 取得できていない情報は判定しない（呼び出し側で ready=false や不明にする）。
 * 提案の文言は、コンサルタントが仕事を引き受ける表現にし、保存済みの情報を超えた断定はしない。 */

import { getOperation } from '@/lib/operationKnowledge/lookup';
import type { PlanProgress, Stage3Status } from './companionProgressFacts';
import { PLAN_GAP_RATIO, STALL_DAYS, type ExecutionFacts } from './companionRisk';

export type CompanionRole = 'admin' | 'manager' | 'member';

export type CompanionSnapshot = {
  ready: boolean;
  companyId: string;
  strategyId: string;
  role: CompanionRole | null;
  currentPath: string;
  dirty: boolean;
  companyNameEntered: boolean;
  financeEntered: boolean;
  issueCount: number;
  stage2Started: boolean;
  stage2Generated: boolean;
  /** 保存済みのSTAGE2の状態を取得できたか（取得できなければ確定の判定はしない） */
  stage2Known: boolean;
  stage2Confirmed: boolean;
  /** 確定版と編集内容が異なる（確定後の未反映の変更がある） */
  stage2Pending: boolean;
  departmentCount: number;
  projectCount: number;
  stage3Status: Stage3Status;
  stage4Plans: PlanProgress | null;
  /** 実行開始後の状態。取得できなければ null（未登録・未算定は問題として扱わない） */
  execution: ExecutionFacts | null;
};

export type CompanionAction = {
  kind: 'progress' | 'advice';
  key: string;
  title: string;
  message: string;
  href: string;
  linkLabel: string;
  canEdit: boolean;
  steps: string[];
  /** 提案からの依頼（ボタン）の表示名と、AIに渡す依頼文。未指定なら汎用の相談になる */
  consultLabel?: string;
  consultPrompt?: string;
  body?: string;
  status?: 'loading' | 'ready';
  /** 経営点検：初期表示の要約（会話形式） */
  summary?: string;
  /** 経営点検：「経営点検の詳細を見る」で開く全文 */
  detail?: string;
  /** 経営点検：点検日時（常に表示する） */
  checkedLabel?: string;
};

const EDIT_ROLES: ReadonlySet<CompanionRole> = new Set(['admin', 'manager']);

type ProgressStep = {
  id: string;
  title: string;
  message: string;
  href: string;
  linkLabel: string;
  operationId: string;
  consultLabel?: string;
  consultPrompt?: string;
};

function stepsOf(operationId: string): string[] {
  return getOperation(operationId)?.steps.map((s) => s) ?? [];
}

/* 実行開始後の働きかけ。重大な資金・目標の見込みを先に出し、次に未達・停滞・計画との差、登録の案内、最後に順調な実行の振り返り */
function executionStepOf(e: ExecutionFacts | null): ProgressStep | null {
  if (!e) return null;
  if (e.cashShortfalls > 0) {
    return {
      id: 'EXEC_CASH',
      title: '資金繰りの見通しを、私から分析します',
      message: `施策を反映した後の資金繰りで、${e.cashShortfalls}年度に不足の見込みがあります。資金の手当てと支出の順序を、私から整理してお出しできます。`,
      href: '/stage6',
      linkLabel: 'STAGE6の資金繰りを開く',
      operationId: 'stage6.open-cashflow-tab',
      consultLabel: '資金繰りの対策を整理してもらう',
      consultPrompt: '保存済みの資金繰り試算をもとに、不足の見込みへの対策案（資金の手当てと支出の順序）を整理してください。試算の前提も併記してください。',
    };
  }
  if (e.targetGaps > 0) {
    return {
      id: 'EXEC_TARGET',
      title: '経営目標との差を、私と一緒に分析しましょう',
      message: `施策を反映した見通しで、経営目標に届かない見込みが${e.targetGaps}件あります。目標との差を埋める打ち手を、私から改善策としてお出しできます。`,
      href: '/stage6',
      linkLabel: 'STAGE6の目標を開く',
      operationId: 'stage6.open-target-tab',
      consultLabel: '目標との差を埋める改善策を提案してもらう',
      consultPrompt: '保存済みの経営目標と施策の見通しをもとに、目標との差を埋める改善策を3点以内で提案してください。数値は保存済みの情報に限ってください。',
    };
  }
  if (e.krMissed > 0) {
    return {
      id: 'EXEC_MISSED',
      title: '届いていない取り組みの要因を、一緒に分析しましょう',
      message: `期限を過ぎた経営指標のうち${e.krMissed}件で、実績が目標に届いていません。届かなかった要因を私から整理し、次の打ち手をご提案できます。`,
      href: '/execution',
      linkLabel: 'STAGE5で実績を確認する',
      operationId: 'stage5.open-project-execution-panel',
      consultLabel: '進捗と実績から要因を分析してもらう',
      consultPrompt: '保存済みの経営指標の目標と実績をもとに、目標に届いていない要因を分析し、次の打ち手を3点以内で提案してください。',
    };
  }
  if (e.stalledActions > 0) {
    return {
      id: 'EXEC_STALLED',
      title: '止まっている取り組みの原因を、一緒に整理しましょう',
      message: `${e.stalledActions}件の実施事項が、進行中のまま${STALL_DAYS}日以上更新されていません。止まっている原因を私から整理し、次の一歩を一緒に決めましょう。`,
      href: '/execution',
      linkLabel: 'STAGE5で進捗を確認する',
      operationId: 'stage5.save-progress',
      consultLabel: '止まっている原因を整理してもらう',
      consultPrompt: '保存済みの実施事項のうち、30日以上更新されていないものについて、止まっている原因として考えられることと次の一歩を整理してください。原因は推測であることを明記してください。',
    };
  }
  if (e.planGaps > 0) {
    return {
      id: 'EXEC_GAP',
      title: '計画と実績の差を、私と一緒に分析しましょう',
      message: `完了した年度で、計画に対して実績が${Math.round(PLAN_GAP_RATIO * 100)}％以上届いていない売上効果の施策が${e.planGaps}件あります。差の理由を私から整理し、計画の見直しもご提案できます。`,
      href: '/execution',
      linkLabel: 'STAGE5で実績を確認する',
      operationId: 'stage5.register-actuals',
      consultLabel: '計画と実績の差を分析してもらう',
      consultPrompt: '保存済みの計画と実績をもとに、計画との差の理由として考えられることを整理し、計画の見直し案を示してください。事実と推測を区別してください。',
    };
  }
  if (e.krUnregistered > 0) {
    return {
      id: 'EXEC_UNREGISTERED',
      title: '実績の登録を、一緒に進めましょう',
      message: `期限を過ぎた経営指標のうち${e.krUnregistered}件は、実績がまだ登録されていません。登録いただければ、目標との差を私から分析してお伝えします。（未登録は、未達を意味するものではありません）`,
      href: '/execution',
      linkLabel: 'STAGE5で実績を登録する',
      operationId: 'stage5.register-actuals',
      consultLabel: '実績の登録項目を整理してもらう',
      consultPrompt: '実績が未登録の経営指標について、登録に必要な項目と確認事項を整理してください。未登録であっても未達とは扱わないでください。',
    };
  }
  if (e.krAchieved > 0) {
    return {
      id: 'EXEC_REFLECT',
      title: '順調な取り組みを、振り返りましょう',
      message: `期限を過ぎた経営指標${e.krAchieved}件が目標に届いています。うまくいっている要因を私から整理し、次の成果につなげる打ち手をお出しできます。`,
      href: '/execution',
      linkLabel: 'STAGE5で振り返る',
      operationId: 'stage5.save-feedback',
      consultLabel: 'うまくいっている要因を振り返ってもらう',
      consultPrompt: '保存済みの実績で目標に届いている経営指標について、うまくいっている要因を整理し、次の成果につなげる打ち手を提案してください。',
    };
  }
  return null;
}

function pickStep(s: CompanionSnapshot): ProgressStep | null {
  if (s.dirty) {
    return {
      id: 'SAVE_PENDING',
      title: '未保存の変更があります',
      message: '保存されていない変更は、まだ次の一歩の判定に反映していません。保存してから、次の一歩を確認してください。',
      href: s.currentPath || '/',
      linkLabel: '保存の状態を確認する',
      operationId: 'common.manual-save',
    };
  }
  if (!s.companyNameEntered) {
    return {
      id: 'ENTER_COMPANY_NAME',
      title: 'まずは御社の基本情報を伺わせてください',
      message: '御社の事業内容や経営の状況が分かれば、私から経営の論点を具体的にお示しできます。まずは会社の基本情報を一緒に整理しましょう。事業の概要を、お聞かせいただけますか？',
      href: '/stage1',
      linkLabel: 'STAGE1を開く',
      operationId: 'stage1.company-name',
      consultLabel: '会社の基本情報を一緒に整理する',
      consultPrompt: '会社の基本情報（事業内容・所在地・従業員規模など）を整理するために、保存済みの情報を確認したうえで、まだ不足している項目を3つ以内で挙げ、順に質問してください。',
    };
  }
  if (!s.financeEntered) {
    return {
      id: 'ENTER_FINANCE',
      title: '財務データから、経営の状況を把握させてください',
      message: '御社の収益力や財務の状況が分かれば、今後の経営課題を私からお示しできます。決算資料（PDF・Excel・CSV）をいただければ、財務データの整理は私が進めます。',
      href: '/stage1',
      linkLabel: 'STAGE1の財務データを開く',
      operationId: 'common.attach-documents',
      consultLabel: '決算資料の確認項目を整理してもらう',
      consultPrompt: '財務データを整理するために必要な決算資料と、確認すべき項目を一覧にしてください。保存済みの情報にない数値は作らず、不足している項目として示してください。',
    };
  }
  if (s.issueCount === 0) {
    return {
      id: 'ADD_ISSUE',
      title: '経営課題を一緒に整理しましょう',
      message: '御社の財務データがそろいましたね。次は、現在の収益構造や事業の状況を踏まえて、今後の成長に向けた経営課題を整理していきたいと思います。私から経営課題の案をお出ししましょうか？',
      href: '/stage1',
      linkLabel: 'STAGE1の論点整理を開く',
      operationId: 'stage1.add-issue',
      consultLabel: '経営課題の案を出してもらう',
      consultPrompt: '保存済みの財務データと会社情報をもとに、御社の経営課題の案を3点以内で挙げてください。各課題には根拠となる数値や項目を添え、事実と推測を区別してください。保存済みの情報にない数値は作らないでください。',
    };
  }
  if (!s.stage2Started) {
    return {
      id: 'GO_STAGE2',
      title: '経営戦略の検討に進みましょう',
      message: `経営課題が${s.issueCount}件整理されています。次は、御社がどのような企業を目指し、どの顧客にどんな価値を提供するかを一緒に考えたいと思います。経営戦略の論点も、私から整理してお出しできます。`,
      href: '/stage1',
      linkLabel: 'STAGE1でSTAGE2へ進む',
      operationId: 'stage1.go-to-stage2',
      consultLabel: '経営戦略の論点を整理してもらう',
      consultPrompt: '保存済みの経営課題をもとに、経営戦略を検討するための論点を3点以内で整理してください。各論点が、どの経営課題に対応するかを示してください。',
    };
  }
  if (!s.stage2Generated) {
    return {
      id: 'STAGE2_GENERATE',
      title: '経営戦略の原案を、私からお出ししましょうか',
      message: '戦略議論でお考えを伺ったうえで、経営戦略の原案を私がまとめることができます。原案は、ご確認いただくまで部門戦略には反映しません。',
      href: '/stage2',
      linkLabel: 'STAGE2を開く',
      operationId: 'stage2.generate-final',
      consultLabel: '経営戦略の原案を作ってもらう',
      consultPrompt: 'STAGE2の戦略議論の回答と保存済みの経営課題をもとに、経営戦略の原案の骨子を作ってください。保存済みの回答にない内容は補わず、不足している点を明示してください。原案は確定するまで反映されないことを前提にしてください。',
    };
  }
  if (!s.stage2Known) return null;
  if (!s.stage2Confirmed) {
    return {
      id: 'STAGE2_CONFIRM',
      title: '経営戦略の原案を一緒に確かめましょう',
      message: '経営戦略の原案ができています。御社が目指す姿や戦略の根拠に納得いただけるか、私から確認すべき点を整理してお伝えできます。合意できたら、確定して部門の検討に進みましょう。',
      href: '/stage2',
      linkLabel: 'STAGE2で確定する',
      operationId: 'stage2.commit-final-strategy',
      consultLabel: '確認すべき点を整理してもらう',
      consultPrompt: '保存済みのSTAGE2の経営戦略の原案について、確定する前に確認すべき点を3点以内で整理してください。根拠が不足している箇所も示してください。',
    };
  }
  if (s.stage2Pending) {
    return {
      id: 'STAGE2_PENDING',
      title: '確定後の変更を、確定版に反映しましょう',
      message: '経営戦略の編集内容が、確定版とまだ異なっています。変更点を私から整理してお示しするので、内容を確かめて確定し直すと、各部門の検討に進めます。',
      href: '/stage2',
      linkLabel: 'STAGE2で確認する',
      operationId: 'stage2.commit-final-strategy',
      consultLabel: '変更点を整理してもらう',
      consultPrompt: 'STAGE2の確定版と編集内容の違いを整理し、確定し直す前に確認すべき点を示してください。',
    };
  }
  if (s.departmentCount === 0) {
    return {
      id: 'STAGE3_ADD_DEPARTMENT',
      title: '各部門の役割を、一緒に考えましょう',
      message: '御社の経営戦略が固まりましたね。この戦略を実現するために、各部門がどのような役割を果たすべきかを私から整理してお出しできます。まずは、部門の構成を教えていただけますか？',
      href: '/cascade',
      linkLabel: 'STAGE3を開く',
      operationId: 'stage3.add-department',
      consultLabel: '各部門の役割を整理してもらう',
      consultPrompt: '確定した全社戦略を実現するために、各部門が果たすべき役割を整理してください。部門の一覧が保存されていない場合は、必要な部門の構成を質問してください。',
    };
  }
  if (s.projectCount === 0) {
    return {
      id: 'STAGE3_PROJECT',
      title: '部門の戦略書を、私と一緒に作りましょう',
      message: '全社戦略を実現するために、各部門が担う役割と取り組みを私から整理できます。部門戦略の原案から重点プロジェクトを選ぶ際も、判断材料をお出しします。',
      href: '/cascade',
      linkLabel: 'STAGE3を開く',
      operationId: 'stage3.generate-department-draft',
      consultLabel: '部門の戦略の原案を整理してもらう',
      consultPrompt: '確定した全社戦略と保存済みの部門の情報をもとに、部門ごとの戦略の原案で検討すべき重点を整理してください。保存されていない施策は作らないでください。',
    };
  }
  if (s.stage3Status === 'unknown') return null;
  if (s.stage3Status !== 'confirmed') {
    return {
      id: 'STAGE3_CONFIRM',
      title: '部門の戦略書の確定を、一緒に確認しましょう',
      message: '部門の戦略書の内容がそろってきました。確定前に確認すべき点を私から整理してお伝えできます。確定すると、実行計画の検討に進みます。',
      href: '/cascade',
      linkLabel: 'STAGE3で確定する',
      operationId: 'stage3.confirm-strategy-book',
      consultLabel: '確定前の確認点を整理してもらう',
      consultPrompt: '保存済みの部門の戦略書について、確定する前に確認すべき点を整理してください。',
    };
  }
  const plans = s.stage4Plans;
  if (!plans) return null;
  if (plans.notPlanned > 0) {
    return {
      id: 'STAGE4_PLAN',
      title: '実行計画の作成を、私が支援します',
      message: `重点プロジェクトのうち、実行計画がまだ${plans.notPlanned}件あります。目指す状態・具体的な行動・担当・成果指標を、私から案としてお出しできます。`,
      href: '/okr',
      linkLabel: 'STAGE4を開く',
      operationId: 'stage4.generate-plan',
      consultLabel: '実行計画の案を作ってもらう',
      consultPrompt: '保存済みの重点プロジェクトをもとに、実行計画の案（目指す状態・具体的な行動・担当・成果指標）を整理してください。担当者や数値が保存されていない場合は、決めずに確認事項として示してください。',
    };
  }
  if (plans.saved > 0) {
    return {
      id: 'STAGE4_ADOPT',
      title: '実行計画の採用を、判断材料とともに整理します',
      message: `保存済みの実行計画のうち、採用がまだ${plans.saved}件あります。内容の確認点を私からお伝えできます。採用の判断は、御社でお決めください。`,
      href: '/okr',
      linkLabel: 'STAGE4で採用する',
      operationId: 'stage4.adopt-plan',
      consultLabel: '採用前の確認点を整理してもらう',
      consultPrompt: '保存済みの実行計画について、採用する前に確認すべき点を整理してください。採用の判断は利用者が行うことを前提にしてください。',
    };
  }
  if (plans.adopted > 0) {
    const startedNote = plans.started > 0 ? `開始済みの施策は${plans.started}件です。` : '';
    return {
      id: 'STAGE4_START',
      title: '実行開始の準備を整理しましょう',
      message: `採用した実行計画のうち、開始がまだ${plans.adopted}件あります。${startedNote}開始の前に確認すべき点を私から整理してお伝えできます。`,
      href: '/okr',
      linkLabel: 'STAGE4で実行を開始する',
      operationId: 'stage4.start-execution',
      consultLabel: '実行開始の準備を整理してもらう',
      consultPrompt: '採用済みの実行計画について、開始の前に確認すべき点と準備事項を整理してください。',
    };
  }
  return executionStepOf(s.execution);
}

export function judgeCompanion(s: CompanionSnapshot): CompanionAction | null {
  if (!s.ready || !s.companyId || !s.strategyId || !s.role) return null;
  const step = pickStep(s);
  if (!step) return null;
  const canEdit = EDIT_ROLES.has(s.role);
  return {
    kind: 'progress',
    key: `${step.id}:${s.companyId}:${s.strategyId}`,
    title: step.title,
    message: canEdit || step.id === 'SAVE_PENDING' ? step.message : `${step.message}（編集は管理者・管理職が行います）`,
    href: step.href,
    linkLabel: step.linkLabel,
    canEdit,
    steps: stepsOf(step.operationId),
    consultLabel: step.consultLabel,
    consultPrompt: step.consultPrompt,
  };
}

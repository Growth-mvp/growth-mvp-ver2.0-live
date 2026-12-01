/* AI経営コンサルタントの自律伴走：次の一歩（操作・進行）を、保存済みデータから決定的に判定する。
 * AIは使わない（経営上の助言は companionMilestones が節目で別に扱う）。
 * 取得できていない情報は判定しない（呼び出し側で ready=false や不明にする）。 */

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
      title: '資金繰りの見込みに注意が必要です',
      message: `施策を反映した後の資金繰りで、${e.cashShortfalls}年度に不足の見込みがあります。資金の手当てと支出の順序を、一緒に確かめましょう。`,
      href: '/stage6',
      linkLabel: 'STAGE6の資金繰りを開く',
      operationId: 'stage6.open-cashflow-tab',
    };
  }
  if (e.targetGaps > 0) {
    return {
      id: 'EXEC_TARGET',
      title: '経営目標に届かない見込みがあります',
      message: `施策を反映した見通しで、経営目標に届かない見込みが${e.targetGaps}件あります。目標との差を埋める打ち手を、一緒に検討しましょう。`,
      href: '/stage6',
      linkLabel: 'STAGE6の目標を開く',
      operationId: 'stage6.open-target-tab',
    };
  }
  if (e.krMissed > 0) {
    return {
      id: 'EXEC_MISSED',
      title: '実績が目標に届いていない取り組みがあります',
      message: `期限を過ぎた経営指標のうち${e.krMissed}件で、実績が目標に届いていません。届かなかった理由を一緒に整理し、次の打ち手を決めましょう。`,
      href: '/execution',
      linkLabel: 'STAGE5で実績を確認する',
      operationId: 'stage5.open-project-execution-panel',
    };
  }
  if (e.stalledActions > 0) {
    return {
      id: 'EXEC_STALLED',
      title: '実行が止まっている取り組みがあります',
      message: `${e.stalledActions}件の実施事項が、進行中のまま${STALL_DAYS}日以上更新されていません。止まっている原因を確かめ、次の一歩を決めましょう。`,
      href: '/execution',
      linkLabel: 'STAGE5で進捗を確認する',
      operationId: 'stage5.save-progress',
    };
  }
  if (e.planGaps > 0) {
    return {
      id: 'EXEC_GAP',
      title: '計画と実績に差が出ています',
      message: `完了した年度で、計画に対して実績が${Math.round(PLAN_GAP_RATIO * 100)}％以上届いていない売上効果の施策が${e.planGaps}件あります。差の理由を確かめ、計画を見直すかを一緒に検討しましょう。`,
      href: '/execution',
      linkLabel: 'STAGE5で実績を確認する',
      operationId: 'stage5.register-actuals',
    };
  }
  if (e.krUnregistered > 0) {
    return {
      id: 'EXEC_UNREGISTERED',
      title: '実績を登録しましょう',
      message: `期限を過ぎた経営指標のうち${e.krUnregistered}件は、実績がまだ登録されていません。登録すると、目標との差を一緒に確かめられます。`,
      href: '/execution',
      linkLabel: 'STAGE5で実績を登録する',
      operationId: 'stage5.register-actuals',
    };
  }
  if (e.krAchieved > 0) {
    return {
      id: 'EXEC_REFLECT',
      title: '順調に進んでいます。振り返りましょう',
      message: `期限を過ぎた経営指標${e.krAchieved}件が目標に届いています。うまくいっている要因を振り返り、次の成果につなげましょう。`,
      href: '/execution',
      linkLabel: 'STAGE5で振り返る',
      operationId: 'stage5.save-feedback',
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
      title: '次は会社の基本情報を入力しましょう',
      message: 'まず御社の事業や経営の状況を把握させてください。会社の基本情報から一緒に整理していきましょう。',
      href: '/stage1',
      linkLabel: 'STAGE1を開く',
      operationId: 'stage1.company-name',
    };
  }
  if (!s.financeEntered) {
    return {
      id: 'ENTER_FINANCE',
      title: '財務データを入れると、現状分析が始まります',
      message: '御社の収益力や財務の状況を把握し、今後の経営課題を一緒に考えたいと思います。決算資料（PDF・Excel・CSV）をご用意いただけますか？ チャットへの添付、または財務データの入力から進められます。',
      href: '/stage1',
      linkLabel: 'STAGE1の財務データを開く',
      operationId: 'common.attach-documents',
    };
  }
  if (s.issueCount === 0) {
    return {
      id: 'ADD_ISSUE',
      title: '論点を1件作りましょう',
      message: '財務データがそろいました。次は数値をもとに、御社が優先して取り組むべき経営課題を整理していきましょう。気になっていることがあれば、ぜひ聞かせてください。',
      href: '/stage1',
      linkLabel: 'STAGE1の論点整理を開く',
      operationId: 'stage1.add-issue',
    };
  }
  if (!s.stage2Started) {
    return {
      id: 'GO_STAGE2',
      title: 'STAGE2（経営戦略）へ進めます',
      message: `経営課題が${s.issueCount}件整理されています。これを踏まえて、御社がどのような企業を目指し、どの顧客にどんな価値を提供するか、一緒に経営戦略を考えていきませんか？`,
      href: '/stage1',
      linkLabel: 'STAGE1でSTAGE2へ進む',
      operationId: 'stage1.go-to-stage2',
    };
  }
  if (!s.stage2Generated) {
    return {
      id: 'STAGE2_GENERATE',
      title: '経営戦略を生成しましょう',
      message: '経営戦略の検討を進めましょう。戦略議論で御社のお考えを伺い、経営戦略の原案にまとめることができます。原案はご確認・確定いただくまで部門戦略には反映しません。',
      href: '/stage2',
      linkLabel: 'STAGE2を開く',
      operationId: 'stage2.generate-final',
    };
  }
  if (!s.stage2Known) return null;
  if (!s.stage2Confirmed) {
    return {
      id: 'STAGE2_CONFIRM',
      title: '経営戦略を確定しましょう',
      message: '経営戦略の原案ができています。御社が目指す姿や戦略の根拠に納得できるか、一緒に確認しましょう。合意できた戦略を確定すると、各部門の役割の検討に進めます。',
      href: '/stage2',
      linkLabel: 'STAGE2で確定する',
      operationId: 'stage2.commit-final-strategy',
    };
  }
  if (s.stage2Pending) {
    return {
      id: 'STAGE2_PENDING',
      title: '確定後の変更が、まだ確定版に反映されていません',
      message: '経営戦略の編集内容が、確定版と異なっています。内容を確かめて確定し直すと、各部門の検討に進めます。',
      href: '/stage2',
      linkLabel: 'STAGE2で確認する',
      operationId: 'stage2.commit-final-strategy',
    };
  }
  if (s.departmentCount === 0) {
    return {
      id: 'STAGE3_ADD_DEPARTMENT',
      title: '事業・部門を追加しましょう',
      message: '御社の経営戦略が固まりましたね。次は、この戦略を実現するために各部門がどのような役割を果たすべきか、一緒に考えていきましょう。',
      href: '/cascade',
      linkLabel: 'STAGE3を開く',
      operationId: 'stage3.add-department',
    };
  }
  if (s.projectCount === 0) {
    return {
      id: 'STAGE3_PROJECT',
      title: '部門の戦略書を作りましょう',
      message: '全社戦略を実現するために、各部門がどのような役割を担い、どんな取り組みを進めるべきか、一緒に検討しましょう。部門戦略の原案から重点プロジェクトを選べます。',
      href: '/cascade',
      linkLabel: 'STAGE3を開く',
      operationId: 'stage3.generate-department-draft',
    };
  }
  if (s.stage3Status === 'unknown') return null;
  if (s.stage3Status !== 'confirmed') {
    return {
      id: 'STAGE3_CONFIRM',
      title: '部門の戦略書を確定しましょう',
      message: '部門の戦略書の内容がそろってきました。内容を確かめて確定すると、実行計画の検討に進めます。確定するまでは、部門の戦略は正式な戦略になりません。',
      href: '/cascade',
      linkLabel: 'STAGE3で確定する',
      operationId: 'stage3.confirm-strategy-book',
    };
  }
  const plans = s.stage4Plans;
  if (!plans) return null;
  if (plans.notPlanned > 0) {
    return {
      id: 'STAGE4_PLAN',
      title: '実行計画を作りましょう',
      message: `重点プロジェクトのうち、実行計画がまだ${plans.notPlanned}件あります。目指す状態・具体的な行動・担当・成果指標を明確にしていきましょう。実行計画の検討を支援します。`,
      href: '/okr',
      linkLabel: 'STAGE4を開く',
      operationId: 'stage4.generate-plan',
    };
  }
  if (plans.saved > 0) {
    return {
      id: 'STAGE4_ADOPT',
      title: '実行計画を採用しましょう',
      message: `保存済みの実行計画のうち、採用がまだ${plans.saved}件あります。内容を確かめて採用すると、実行の準備に進めます。`,
      href: '/okr',
      linkLabel: 'STAGE4で採用する',
      operationId: 'stage4.adopt-plan',
    };
  }
  if (plans.adopted > 0) {
    const startedNote = plans.started > 0 ? `開始済みの施策は${plans.started}件です。` : '';
    return {
      id: 'STAGE4_START',
      title: '実行を始めましょう',
      message: `採用した実行計画のうち、開始がまだ${plans.adopted}件あります。${startedNote}開始すると、実行状況と実績をもとに次の一手を一緒に確認できます。`,
      href: '/okr',
      linkLabel: 'STAGE4で実行を開始する',
      operationId: 'stage4.start-execution',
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
  };
}

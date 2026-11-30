import type { ZodError, ZodIssue } from 'zod';

/* 入力（STAGE1〜3の保存データ）の検証エラーを、利用者に分かる日本語にする。
 * 英語の検証メッセージや内部のパスは通常画面に出さず、開発者向けのログに残す。 */

export type InputStage = 'STAGE1' | 'STAGE2' | 'STAGE3';

export type InputIssueView = {
  stage: InputStage | null;
  item: string;
  /** 利用者が直せる問題か（システム側の問題なら false） */
  fixable: boolean;
  message: string;
};

const SWOT_JA: Record<string, string> = { strength: '強み', weakness: '弱み', opportunity: '機会', threat: '脅威' };
const STAGE1_JA: Record<string, string> = {
  financeYears: '財務実績',
  operatingMarginPct: '営業利益率',
  roicPct: 'ROIC',
  waccPct: 'WACC',
};
const STAGE2_JA: Record<string, string> = {
  finalStory: '最終戦略',
  customerValue: '顧客にとっての価値',
  priorityThemes: '全社の重点テーマ',
  decisionCriteria: '全社の判断基準',
  deploymentPrinciples: '部門への展開原則',
  evidence: '6つの問いの回答',
};
const DEPARTMENT_JA: Record<string, string> = {
  name: '部門名',
  mission: '部門の使命',
  strategicRole: '部門の役割',
  keyIssues: '部門の重点課題',
  interDeptCollab: '部門間の連携事項',
  alignmentRiskPoints: '整合性に関するリスク',
  winPatterns: '勝ち筋',
  focusLevers: '重点施策',
};
const PROJECT_JA: Record<string, string> = {
  title: 'プロジェクト名',
  hypothesis: '仮説',
  rationale: '背景',
  role: '役割',
  ownerName: '担当者',
};
const KPI_FIELD_JA: Record<string, string> = { id: 'ID', label: '名称', target: '目標値', unit: '単位', due: '期限', owner: '担当' };

const STAGE_NAME: Record<InputStage, string> = { STAGE1: 'STAGE1', STAGE2: 'STAGE2', STAGE3: 'STAGE3' };

function itemOf(path: string[]): { stage: InputStage | null; item: string } {
  const [top, second, third, , field] = path;
  if (top === 'stage1') return { stage: 'STAGE1', item: STAGE1_JA[second] ?? '財務情報' };
  if (top === 'stage2') {
    if (second === 'swot') return { stage: 'STAGE2', item: `SWOT（${SWOT_JA[third] ?? 'SWOT'}）` };
    return { stage: 'STAGE2', item: STAGE2_JA[second] ?? '戦略の内容' };
  }
  if (top === 'stage3') {
    if (second === 'department') return { stage: 'STAGE3', item: DEPARTMENT_JA[third] ?? '部門の情報' };
    if (second === 'project') {
      if (third === 'kpis') {
        const n = Number(path[3]);
        const name = KPI_FIELD_JA[String(field)] ?? 'KPI';
        return { stage: 'STAGE3', item: Number.isInteger(n) ? `KPI ${n + 1}件目の${name}` : 'KPI' };
      }
      return { stage: 'STAGE3', item: PROJECT_JA[third] ?? 'プロジェクトの情報' };
    }
    if (second === 'bridge') return { stage: 'STAGE3', item: '戦略ブリッジ' };
    if (second === 'otherDepartments') return { stage: 'STAGE3', item: '他部門から引き継ぐ情報' };
    return { stage: 'STAGE3', item: 'STAGE3の情報' };
  }
  return { stage: null, item: '' };
}

/** 1件の検証エラーを、利用者向けの文にする（原因のSTAGEと項目名を示す） */
export function inputIssueOf(issue: ZodIssue): InputIssueView {
  const path = issue.path.map(String);
  const { stage, item } = itemOf(path);
  if (!stage) {
    return {
      stage: null,
      item: '',
      fixable: false,
      message: '計画書を作れませんでした（システム側の問題です）。時間をおいて、もう一度お試しください。',
    };
  }
  const where = `${STAGE_NAME[stage]}の「${item}」`;
  if (issue.code === 'too_big') {
    return { stage, item, fixable: true, message: `${where}が長すぎるため、計画書を作れません。${STAGE_NAME[stage]}の内容を短くして、もう一度お試しください。` };
  }
  if (issue.code === 'too_small') {
    return { stage, item, fixable: true, message: `${where}が空のため、計画書を作れません。${STAGE_NAME[stage]}で内容を入力して、もう一度お試しください。` };
  }
  return { stage, item, fixable: true, message: `${where}の形式が正しくないため、計画書を作れません。${STAGE_NAME[stage]}の内容を確認して、もう一度お試しください。` };
}

/** 検証エラー全体を、利用者向けの文（重複を除く）と開発者向けの記録（値は含めない）にする */
export function inputErrorReportOf(e: ZodError): { messages: string[]; developer: string } {
  const views = e.issues.map(inputIssueOf);
  const messages = [...new Set(views.map((v) => v.message))];
  const developer = e.issues
    .map((i) => `${i.path.join('.') || '(root)'} [${i.code}]`)
    .join(', ');
  return { messages, developer };
}

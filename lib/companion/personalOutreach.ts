/* 担当プロジェクトが登録されていない一般社員への、初回の申し出。
 * 所属部門と個人プロフィールに限って踏まえ、課題は断定しない。同じ内容は、状況が変わるまで繰り返さない。 */
import type { CompanionAction } from './companionEngine';
import type { KeyValueStorage } from './companionPolicy';

export type OutreachInput = {
  companyId: string;
  userId: string;
  departmentName: string | null;
  positionLabel: string | null;
};

const PREFIX = 'growth.personalOutreach.v1';

export function outreachKeyOf(input: OutreachInput): string {
  return ['OUTREACH', input.companyId, input.userId, input.departmentName ?? '-', input.positionLabel ?? '-'].join(':');
}

export function outreachCardOf(input: OutreachInput): CompanionAction {
  const dept = input.departmentName ? `${input.departmentName}の方針を踏まえて、` : '';
  const who = input.positionLabel ? `${input.positionLabel}として、` : '';
  return {
    kind: 'progress',
    key: outreachKeyOf(input),
    title: '業務のご相談',
    message: `${dept}あなたの業務で改善できそうなことや、仕事上の課題を一緒に考えましょうか？`,
    href: '',
    linkLabel: '',
    canEdit: true,
    steps: [],
    consultLabel: '業務の改善を一緒に考える',
    consultPrompt: `${who}私の業務で改善できそうなことや、仕事上の課題を一緒に整理してください。${dept ? `所属部門（${input.departmentName}）の方針も踏まえてください。` : ''}`,
  };
}

function scoped(userId: string, companyId: string): string {
  return `${PREFIX}:${userId}:${companyId}`;
}

export function readOutreachShown(storage: KeyValueStorage, userId: string, companyId: string): string | null {
  try {
    return storage.getItem(scoped(userId, companyId));
  } catch {
    return null;
  }
}

export function recordOutreachShown(storage: KeyValueStorage, userId: string, companyId: string, key: string): void {
  try {
    storage.setItem(scoped(userId, companyId), key);
  } catch {
    /* 記録できない環境では、同じ申し出が次の表示で一度多く出るだけ */
  }
}

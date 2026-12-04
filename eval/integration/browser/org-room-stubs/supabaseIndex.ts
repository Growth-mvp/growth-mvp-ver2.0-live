/* 組織変革ルームの実ブラウザ検証用（評価専用）：@/utils/supabase の一部。取得は空、書き込みは禁止。 */
export async function getOrgAlignmentCasesByUser(): Promise<unknown[]> {
  return [];
}

export async function requestOrgAlignmentCase(): Promise<never> {
  throw new Error('harness: 旧い送信経路（requestOrgAlignmentCase）は使われない想定');
}

export async function deleteOrgAlignmentCase(): Promise<never> {
  throw new Error('harness: 削除は検証の対象外');
}

export type OrgAlignmentCaseListItem = Record<string, unknown>;

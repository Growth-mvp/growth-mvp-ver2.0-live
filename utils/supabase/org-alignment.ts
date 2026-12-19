// /utils/supabase/org-alignment.ts
'use client';

import { supabase } from './client';

export type SaveOrgAlignmentCaseInput = {
  companyId?: string | null;
  userId?: string | null;

  situationText: string;
  myRecognitionText: string;
  idealText: string;
  expectationText: string;

  counterpartyType: string;
  counterpartyDetail?: string;
  visibilityMode: string;

  aiResult: unknown;
};

/**
 * 組織変革・認識のズレケースを Supabase に保存する
 * status は 'generated' で初期化される
 */
export async function saveOrgAlignmentCase(input: SaveOrgAlignmentCaseInput) {
  const { data, error } = await supabase
    .from('org_alignment_cases')
    .insert({
      company_id: input.companyId ?? null,
      created_by: input.userId ?? null,

      status: 'generated',

      situation_text: input.situationText,
      my_recognition_text: input.myRecognitionText,
      ideal_text: input.idealText,
      expectation_text: input.expectationText,

      counterparty_type: input.counterpartyType,
      counterparty_detail: input.counterpartyDetail ?? null,
      visibility_mode: input.visibilityMode,

      ai_result: input.aiResult,
      updated_at: new Date().toISOString(),
    })
    .select('id')
    .single();

  if (error) {
    throw error;
  }

  return data;
}

/**
 * 組織変革ケースをすり合わせ依頼状態に更新する
 * status を 'alignment_requested' に、requested_at に現在時刻を設定
 */
export async function requestOrgAlignmentCase(
  caseId: string,
  visibilityMode: string,
) {
  const { data, error } = await supabase
    .from('org_alignment_cases')
    .update({
      status: 'alignment_requested',
      visibility_mode: visibilityMode,
      requested_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', caseId)
    .select('id')
    .single();

  if (error) {
    throw error;
  }

  return data;
}

export type OrgAlignmentCaseListItem = {
  id: string;
  status: string;
  situation_text: string | null;
  my_recognition_text: string | null;
  ideal_text: string | null;
  expectation_text: string | null;
  counterparty_type: string | null;
  counterparty_detail: string | null;
  visibility_mode: string | null;
  ai_result: any | null;
  private_alignment_draft: unknown;
  requested_at: string | null;
  created_at: string | null;
  updated_at: string | null;
};

/** 本人の投稿の ID。匿名の投稿は作成者列が空のため、保護領域（所有者）からも読む */
async function ownedCaseIdsOf(userId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('org_alignment_case_owners')
    .select('case_id')
    .eq('user_id', userId);
  if (error) {
    // 移行前（保護領域の表が無い）は、作成者列だけで絞る
    if (error.code === '42P01') return [];
    throw new Error(error.message || 'すり合わせ履歴の確認に失敗しました。');
  }
  return (data ?? []).map((row: { case_id: string }) => row.case_id);
}

/** 本人の投稿だけに絞る（作成者列が一致する投稿、または保護領域で本人の投稿） */
function restrictToOwner<Q extends { eq: Function; or: Function }>(query: Q, userId: string, caseIds: string[]): Q {
  if (caseIds.length === 0) return query.eq('created_by', userId);
  return query.or(`created_by.eq.${userId},id.in.(${caseIds.join(',')})`);
}

/**
 * ユーザーが作成した組織変革ケース一覧を取得する
 * 新しい順でソートされます
 */
export async function getOrgAlignmentCasesByUser(userId: string, companyId?: string | null) {
  const caseIds = await ownedCaseIdsOf(userId);
  const base = supabase
    .from('org_alignment_cases')
    .select(
      `
      id,
      status,
      situation_text,
      my_recognition_text,
      ideal_text,
      expectation_text,
      counterparty_type,
      counterparty_detail,
      visibility_mode,
      ai_result,
      private_alignment_draft,
      requested_at,
      created_at,
      updated_at
      `,
    );
  const scoped = companyId ? base.eq('company_id', companyId) : base;
  const { data, error } = await restrictToOwner(scoped, userId, caseIds).order('created_at', { ascending: false });

  if (error) {
    console.error('getOrgAlignmentCasesByUser error:', {
      message: error.message,
      details: error.details,
      hint: error.hint,
      code: error.code,
    });

    throw new Error(
      error.message || '自分のすり合わせ履歴の取得に失敗しました。',
    );
  }

  return data ?? [];
}

/**
 * 組織変革ケースを削除する（本人の投稿だけ）。
 * 移行後は削除の関数を使う。関数がまだ無い移行前だけ、従来の直接削除（作成者列・保護領域で絞る）に戻る。
 */
export async function deleteOrgAlignmentCase(
  caseId: string,
  userId: string,
) {
  if (!caseId || !userId) {
    throw new Error('削除対象またはユーザー情報が不足しています。');
  }

  const { data, error } = await supabase.rpc('delete_org_alignment_case', { p_case_id: caseId });

  if (error && isMissingDeleteFunction(error)) {
    return deleteOrgAlignmentCaseDirectly(caseId, userId);
  }
  if (error) {
    console.error('[deleteOrgAlignmentCase] failed:', error);
    throw new Error('すり合わせ履歴の削除に失敗しました。');
  }
  // 0件は「消えていない」こと（対象がない・本人の投稿でない）。成功と表示しない
  if (!data || Number(data) === 0) {
    throw new Error('すり合わせ履歴を削除できませんでした。画面を再読み込みして、もう一度お試しください。');
  }

  return true;
}

/** 削除の関数が無い（移行の前）ことを表すエラーか */
function isMissingDeleteFunction(error: { code?: string }): boolean {
  return error.code === 'PGRST202' || error.code === '42883';
}

async function deleteOrgAlignmentCaseDirectly(caseId: string, userId: string) {
  const caseIds = await ownedCaseIdsOf(userId);
  const { data, error } = await restrictToOwner(
    supabase.from('org_alignment_cases').delete().eq('id', caseId).select('id'),
    userId,
    caseIds,
  );

  if (error) {
    console.error('[deleteOrgAlignmentCase] failed:', error);
    throw new Error('すり合わせ履歴の削除に失敗しました。');
  }
  if (!data || data.length === 0) {
    throw new Error('すり合わせ履歴を削除できませんでした。画面を再読み込みして、もう一度お試しください。');
  }

  return true;
}

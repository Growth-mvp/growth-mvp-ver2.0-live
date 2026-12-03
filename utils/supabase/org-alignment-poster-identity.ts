/* 告知の照合に使う投稿者 ID（サーバー内の参照のみ。外部のレスポンスには出さない）。
 * 匿名の投稿は cases.created_by を空にし、投稿者は保護領域（org_alignment_case_owners）に記録される。
 * 保護領域を読めないときは例外にする（照合できないまま告知を通さない）。 */

type SourceRow = {
  case_id: string;
  org_alignment_cases?: { created_by?: string | null; visibility_mode?: string | null } | null;
};

export async function restrictedPosterIds(admin: any, rows: SourceRow[]): Promise<string[]> {
  const restricted = rows.filter((row) => {
    const mode = row.org_alignment_cases?.visibility_mode;
    return mode === 'anonymous' || mode === 'manager_only';
  });

  const ids = new Set<string>();
  for (const row of restricted) {
    const createdBy = row.org_alignment_cases?.created_by;
    if (createdBy) ids.add(createdBy);
  }

  const anonymousCaseIds = restricted
    .filter((row) => row.org_alignment_cases?.visibility_mode === 'anonymous')
    .map((row) => row.case_id);
  if (anonymousCaseIds.length > 0) {
    const { data, error } = await admin
      .from('org_alignment_case_owners')
      .select('case_id, user_id')
      .in('case_id', anonymousCaseIds);
    if (error) throw new Error(`投稿者の保護領域を読めませんでした: ${error.message}`);
    for (const owner of data ?? []) {
      if (owner.user_id) ids.add(owner.user_id);
    }
  }

  return [...ids];
}

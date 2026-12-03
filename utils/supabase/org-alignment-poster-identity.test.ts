import { restrictedPosterIds } from './org-alignment-poster-identity';

/* 最小のフェイク：from(表).select().in(列, 値) の形だけを再現する */
function fakeAdmin(owners: Array<{ case_id: string; user_id: string }>, error: { message: string } | null = null) {
  const calls: string[][] = [];
  return {
    calls,
    from(table: string) {
      return {
        select() {
          return {
            in(_col: string, values: string[]) {
              calls.push([table, ...values]);
              if (table !== 'org_alignment_case_owners') return Promise.resolve({ data: [], error: null });
              return Promise.resolve({
                data: error ? null : owners.filter((o) => values.includes(o.case_id)),
                error,
              });
            },
          };
        },
      };
    },
  };
}

describe('告知の照合に使う投稿者ID', () => {
  it('匿名の投稿者は、作成者列が空でも保護領域から取る', async () => {
    const admin = fakeAdmin([{ case_id: 'c1', user_id: 'poster-1' }]);
    const ids = await restrictedPosterIds(admin, [
      { case_id: 'c1', org_alignment_cases: { created_by: null, visibility_mode: 'anonymous' } },
    ]);
    expect(ids).toEqual(['poster-1']);
  });

  it('管理者にだけ共有・名前を出す投稿は、作成者列から取る（保護領域は読まない）', async () => {
    const admin = fakeAdmin([]);
    const ids = await restrictedPosterIds(admin, [
      { case_id: 'c2', org_alignment_cases: { created_by: 'poster-2', visibility_mode: 'manager_only' } },
      { case_id: 'c3', org_alignment_cases: { created_by: 'poster-3', visibility_mode: 'named' } },
    ]);
    expect(ids).toEqual(['poster-2']);
    expect(admin.calls).toEqual([]);
  });

  it('移行前（保護領域の表が無い）は、作成者列に残っている投稿者で照合する', async () => {
    const admin = fakeAdmin([], { message: 'relation does not exist', code: '42P01' } as never);
    const ids = await restrictedPosterIds(admin, [
      { case_id: 'c1', org_alignment_cases: { created_by: 'poster-1', visibility_mode: 'anonymous' } },
    ]);
    expect(ids).toEqual(['poster-1']);
  });

  it('保護領域を読めなければ例外にする（照合できないまま告知を通さない）', async () => {
    const admin = fakeAdmin([], { message: 'boom' });
    await expect(
      restrictedPosterIds(admin, [{ case_id: 'c1', org_alignment_cases: { created_by: null, visibility_mode: 'anonymous' } }])
    ).rejects.toThrow('投稿者の保護領域を読めませんでした');
  });

  it('同じ投稿者は1回にまとめる', async () => {
    const admin = fakeAdmin([{ case_id: 'c1', user_id: 'poster-1' }]);
    const ids = await restrictedPosterIds(admin, [
      { case_id: 'c1', org_alignment_cases: { created_by: 'poster-1', visibility_mode: 'anonymous' } },
    ]);
    expect(ids).toEqual(['poster-1']);
  });
});

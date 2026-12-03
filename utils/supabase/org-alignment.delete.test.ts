/* 削除の結果（0件・1件）と、保護領域の表が無いときの扱いを、Supabase の差し替えで確かめる */
let deleteRows: Array<{ id: string }> = [];
let ownerRows: Array<{ case_id: string }> = [];
let ownersError: { code: string; message: string } | null = null;

function builder(table: string) {
  const chain: any = {};
  let op: 'select' | 'delete' = 'select';
  for (const m of ['select', 'eq', 'or', 'in']) chain[m] = () => chain;
  chain.delete = () => {
    op = 'delete';
    return chain;
  };
  chain.then = (resolve: (v: unknown) => unknown) => {
    if (table === 'org_alignment_case_owners') {
      return resolve(ownersError ? { data: null, error: ownersError } : { data: ownerRows, error: null });
    }
    return resolve(op === 'delete' ? { data: deleteRows, error: null } : { data: [], error: null });
  };
  return chain;
}

jest.mock('./client', () => ({
  supabase: { from: (table: string) => builder(table) },
}));

import { deleteOrgAlignmentCase } from './org-alignment';

beforeEach(() => {
  deleteRows = [];
  ownerRows = [];
  ownersError = null;
});

describe('組織変革の履歴の削除', () => {
  it('消えた（1件）ときだけ成功とする', async () => {
    deleteRows = [{ id: 'case-1' }];
    await expect(deleteOrgAlignmentCase('case-1', 'user-1')).resolves.toBe(true);
  });

  it('0件（対象がない・本人の投稿でない）は、成功と表示しない', async () => {
    deleteRows = [];
    await expect(deleteOrgAlignmentCase('case-x', 'user-1')).rejects.toThrow('削除できませんでした');
  });

  it('保護領域の表が無い移行前は、作成者列で絞って削除できる', async () => {
    ownersError = { code: '42P01', message: 'relation does not exist' };
    deleteRows = [{ id: 'case-1' }];
    await expect(deleteOrgAlignmentCase('case-1', 'user-1')).resolves.toBe(true);
  });

  it('保護領域を読めない他の失敗は、削除を成功にしない', async () => {
    ownersError = { code: '500', message: 'boom' };
    deleteRows = [{ id: 'case-1' }];
    await expect(deleteOrgAlignmentCase('case-1', 'user-1')).rejects.toThrow();
  });
});

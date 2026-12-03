/* 削除の結果（関数の件数・0件・権限エラー）と、移行前（関数や保護領域の表が無い）の扱いを、Supabase の差し替えで確かめる */
let deleteRows: Array<{ id: string }> = [];
let ownerRows: Array<{ case_id: string }> = [];
let ownersError: { code: string; message: string } | null = null;
let rpcResult: { data: unknown; error: { code: string; message: string } | null } = { data: 0, error: null };
const rpcCalls: Array<{ name: string; args: unknown }> = [];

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
  supabase: {
    from: (table: string) => builder(table),
    rpc: (name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      return Promise.resolve(rpcResult);
    },
  },
}));

import { deleteOrgAlignmentCase } from './org-alignment';

beforeEach(() => {
  deleteRows = [];
  ownerRows = [];
  ownersError = null;
  rpcResult = { data: 0, error: null };
  rpcCalls.length = 0;
});

describe('組織変革の履歴の削除', () => {
  it('削除の関数で1件消えたときだけ成功とし、対象の案件を渡す', async () => {
    rpcResult = { data: 1, error: null };
    await expect(deleteOrgAlignmentCase('case-1', 'user-1')).resolves.toBe(true);
    expect(rpcCalls).toEqual([{ name: 'delete_org_alignment_case', args: { p_case_id: 'case-1' } }]);
  });

  it('関数が0件（対象がない・本人の投稿でない）は、成功と表示しない', async () => {
    rpcResult = { data: 0, error: null };
    await expect(deleteOrgAlignmentCase('case-x', 'user-1')).rejects.toThrow('削除できませんでした');
  });

  it('旧アプリの削除と同じ権限エラーは、失敗として返す', async () => {
    rpcResult = { data: null, error: { code: '42501', message: 'permission denied' } };
    await expect(deleteOrgAlignmentCase('case-1', 'user-1')).rejects.toThrow('削除に失敗しました');
  });

  it('移行の前（削除の関数がまだ無い）は、従来の直接削除で消せる', async () => {
    rpcResult = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    deleteRows = [{ id: 'case-1' }];
    await expect(deleteOrgAlignmentCase('case-1', 'user-1')).resolves.toBe(true);
  });

  it('移行の前で、直接削除も0件なら、成功と表示しない', async () => {
    rpcResult = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    deleteRows = [];
    await expect(deleteOrgAlignmentCase('case-1', 'user-1')).rejects.toThrow('削除できませんでした');
  });

  it('移行の前で保護領域の表が無いときは、作成者列で絞って削除できる', async () => {
    rpcResult = { data: null, error: { code: '42883', message: 'function does not exist' } };
    ownersError = { code: '42P01', message: 'relation does not exist' };
    deleteRows = [{ id: 'case-1' }];
    await expect(deleteOrgAlignmentCase('case-1', 'user-1')).resolves.toBe(true);
  });

  it('移行の前で保護領域を読めない他の失敗は、削除を成功にしない', async () => {
    rpcResult = { data: null, error: { code: '42883', message: 'function does not exist' } };
    ownersError = { code: '500', message: 'boom' };
    deleteRows = [{ id: 'case-1' }];
    await expect(deleteOrgAlignmentCase('case-1', 'user-1')).rejects.toThrow();
  });
});

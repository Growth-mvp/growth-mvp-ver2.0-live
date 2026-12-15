import { mapRequestRpcError } from './org-alignment-requests-server';

describe('個別依頼の関数の失敗を、API の応答に変換する', () => {
  it('権限のない操作は 403 にする', () => {
    expect(mapRequestRpcError({ code: '42501', message: 'not_admin' })).toEqual({ status: 403, error: 'forbidden' });
  });

  it('依頼がなければ 404 にする', () => {
    expect(mapRequestRpcError({ code: 'P0002', message: 'request_not_found' })).toEqual({ status: 404, error: 'request_not_found' });
  });

  it('担当に管理者でない人を指定したら 400 にし、理由を返す', () => {
    expect(mapRequestRpcError({ code: '22023', message: 'assignee_not_admin' })).toEqual({ status: 400, error: 'assignee_not_admin' });
  });

  it('保存済み下書きが見つからない場合は、依頼ではなくケースとして 404 にする', () => {
    expect(mapRequestRpcError({ code: 'P0002', message: 'case_not_found' })).toEqual({ status: 404, error: 'case_not_found' });
  });

  it('空の入力は 400 にする', () => {
    expect(mapRequestRpcError({ code: '22023', message: 'empty_body' })).toEqual({ status: 400, error: 'invalid_input' });
  });

  it('それ以外は 500 にし、内部の詳細を返さない', () => {
    expect(mapRequestRpcError({ code: 'XX000', message: 'secret detail' })).toEqual({ status: 500, error: 'failed_to_save' });
  });
});

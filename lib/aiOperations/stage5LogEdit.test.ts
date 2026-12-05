import { parseLogEdit } from './stage5LogEdit';
describe('履歴編集指示', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  it('記録IDと具体的本文がある明示指示だけ読む', () => {
    expect(parseLogEdit(`STAGE5の履歴「${id}」の本文を「説明会を実施した」に変更して`)).toEqual({ logId: id, text: '説明会を実施した' });
    expect(parseLogEdit('履歴を改善したい')).toBeNull();
    expect(parseLogEdit(`STAGE5の履歴「${id}」の本文を「[FB]管理者」に変更して`)).toBeNull();
    expect(parseLogEdit(`STAGE5の履歴「${id}」の本文を「相談」に変更していい？`)).toBeNull();
  });
});

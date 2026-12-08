/* AIの提案による書き込み（自律操作）の公開スイッチ。既定はOFF。実環境で承認・保存を検証した後に、NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS=true で公開する。 */
export function writeOperationsEnabledFrom(value: string | undefined): boolean {
  return value === 'true';
}

export function writeOperationsEnabled(): boolean {
  return writeOperationsEnabledFrom(process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS);
}

export const WRITE_OPERATIONS_OFF_MESSAGE =
  'この操作は、まだ公開していません。画面（STAGEの各画面）で直接入力してください。';

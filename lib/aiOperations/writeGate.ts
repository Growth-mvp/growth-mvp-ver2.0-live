/* 自律操作の緊急停止スイッチ。既定は有効（既存の自律操作を止めない）。NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS=false のときだけ止める。 */
export function writeOperationsEnabledFrom(value: string | undefined): boolean {
  return value !== 'false';
}

export function writeOperationsEnabled(): boolean {
  return writeOperationsEnabledFrom(process.env.NEXT_PUBLIC_CEO_CHAT_WRITE_OPERATIONS);
}

export const WRITE_OPERATIONS_OFF_MESSAGE =
  'この操作は、現在一時的に停止しています。画面（STAGEの各画面）で直接入力してください。';

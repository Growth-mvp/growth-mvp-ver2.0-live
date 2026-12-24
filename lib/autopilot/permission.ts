/** AutoPilotを実行できるのは、その会社の admin だけ（会社ごとの許可リストは使わない） */
export function canRunAutoPilot(role: string | null | undefined): boolean {
  return role === 'admin';
}

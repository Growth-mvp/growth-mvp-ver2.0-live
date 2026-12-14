/* 検証用の管理クライアント（評価専用）：隔離DBの簡易クライアントへ流す。外部のSupabaseへは接続しない。 */
export function createClient(_url: string, _key: string, _opts?: unknown): any {
  return {
    auth: {
      getUser: async (token: string) => {
        const m = /^test:([0-9a-f-]{36})$/i.exec(token);
        return m ? { data: { user: { id: m[1] } }, error: null } : { data: { user: null }, error: { message: 'invalid' } };
      },
    },
    from: (table: string) => (globalThis as any).__meetingAdmin.from(table),
  };
}

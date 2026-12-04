/* eslint-disable @typescript-eslint/no-explicit-any -- 検証用のスタブ・検証用の読み込みで、本番の型を持たない */
/* 検証用：認証のスタブ。外部のSupabaseへは接続しない（問い合わせはすべて空の結果を返す） */
const USER_ID = (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('uid')) || '00000000-0000-4000-8000-00000000a11c';
const TOKEN = 'test:' + USER_ID;

function thenable(): any {
  const p: any = new Proxy(function () {}, {
    get(_t, k) {
      if (k === 'then') return (res: (v: unknown) => unknown) => res({ data: null, error: null });
      return p;
    },
    apply() {
      return p;
    },
  });
  return p;
}

export const supabase: any = {
  auth: {
    getSession: async () => ({ data: { session: { access_token: TOKEN, user: { id: USER_ID } } }, error: null }),
    getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  },
  from: () => thenable(),
  rpc: () => thenable(),
  storage: thenable(),
  functions: thenable(),
  channel: () => thenable(),
};

export const safeGetSession = async () => ({ ok: true, data: { session: { access_token: TOKEN } }, error: null });
export const getBrowserSupabase = () => supabase;
export const createClient = () => supabase;

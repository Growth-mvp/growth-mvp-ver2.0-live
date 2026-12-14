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

/* 問い合わせは、検証サーバーの隔離DB（/__sb）に流す。実際の画面の保存・読み込みを、同じDBで確かめる */
function query(table: string): any {
  const steps: { m: string; a: unknown[] }[] = [];
  let end: 'many' | 'single' | 'maybe' = 'many';
  const self: any = new Proxy({}, {
    get(_t, k) {
      if (k === 'then') {
        return (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const run = fetch('/__sb', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ table, steps, end }),
          }).then((r) => r.json()).catch((e) => ({ data: null, error: { message: String(e) } }));
          return run.then(res, rej);
        };
      }
      if (k === 'single') return () => { end = 'single'; return self; };
      if (k === 'maybeSingle') return () => { end = 'maybe'; return self; };
      return (...a: unknown[]) => { steps.push({ m: String(k), a }); return self; };
    },
  });
  return self;
}

export const supabase: any = {
  auth: {
    getSession: async () => ({ data: { session: { access_token: TOKEN, user: { id: USER_ID } } }, error: null }),
    getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  },
  from: (table: string) => query(table),
  rpc: () => thenable(),
  storage: thenable(),
  functions: thenable(),
  channel: () => thenable(),
};

export const safeGetSession = async () => ({ ok: true, data: { session: { access_token: TOKEN } }, error: null });
export const getBrowserSupabase = () => supabase;
export const createClient = () => supabase;

export const getSupabaseClient = () => supabase;
export const getCompanyIdFromCookie = (): string | null => null;
export const setCompanyIdCookie = (_id: string) => undefined;
export const isValidUUID = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
export function assertCompanyId(companyId: string | null | undefined): asserts companyId is string {
  if (!companyId || !isValidUUID(companyId)) throw new Error('company_id is missing or invalid.');
}

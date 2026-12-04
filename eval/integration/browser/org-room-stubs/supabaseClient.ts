/* 組織変革ルームの実ブラウザ検証用（評価専用）。実際の Supabase には接続しない。
 * 表示中のユーザーは URL の as（poster / admin-a / admin-b）で決める。画面が直接 Supabase を読むと例外になる。 */
export const COMPANY_ID = '00000000-0000-4000-8000-00000000c0de';
export const USER_IDS: Record<string, string> = {
  poster: 'user-poster',
  'admin-a': 'user-admin-a',
  'admin-b': 'user-admin-b',
};

export function viewerKey(): string {
  try {
    return new URLSearchParams(window.location.search).get('as') ?? sessionStorage.getItem('org-room-test-actor') ?? 'poster';
  } catch {
    return 'poster';
  }
}

export function viewerUserId(): string {
  return USER_IDS[viewerKey()] ?? USER_IDS.poster;
}

export async function safeGetSession() {
  const userId = viewerUserId();
  return {
    ok: true,
    data: { session: { access_token: 'tok-' + userId, user: { id: userId } } },
    error: null,
  };
}

const forbidden = () => {
  throw new Error('harness: 画面が Supabase に直接アクセスした（送信前に DB へ書き込んでいないことの確認で止める）');
};

export const supabase = {
  from: forbidden,
  rpc: forbidden,
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  },
};

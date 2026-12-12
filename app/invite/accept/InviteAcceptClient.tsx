// /app/invite/accept/InviteAcceptClient.tsx
'use client';

import { useEffect, useState, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/utils/supabase/client';
import { clearInviteCookie } from '@/lib/auth/inviteCookieClient';

type InviteInfo = {
  email: string;
  companyId: string;
  companyName: string;
  role: string;
  expiresAt: string;
};

function inviteErrorMessage(data: any): string {
  switch (data?.error) {
    case 'invite_expired':
      return '招待の有効期限が切れています';
    case 'invite_already_used':
      return 'この招待は既に使用されています';
    case 'token_required':
      return '招待の情報が見つかりません。有効期限が切れたか、ブラウザの情報が消えています。招待メールのリンクを開き直してください';
    case 'invite_not_found':
      return '招待が見つかりません（無効または削除されている可能性があります）。招待メールのリンクを開き直してください';
    case 'invalid_invite':
      return '招待が無効です。招待リンクを開き直してください';
    case 'email_mismatch':
      return 'ログイン中のメールアドレスが招待メールと一致しません';
    case 'email_not_confirmed':
      return 'メールアドレスの確認が完了していません。確認メールのリンクを開いてください';
    case 'unauthorized':
      return 'ログインの有効期限が切れています。再度ログインしてください';
    case 'mail_failed':
      return data?.message || '確認メールを送信できませんでした。時間をおいて再度お試しください';
    default:
      return data?.message || 'エラーが発生しました';
  }
}

const LOAD_TIMEOUT_MS = 15_000;
const SESSION_TIMEOUT_MS = 10_000;
const ACCEPT_TIMEOUT_MS = 20_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchJson(input: string, init: RequestInit, timeoutMs: number): Promise<{ ok: boolean; data: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(input, { ...init, signal: controller.signal });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

function withTimeout<T>(promise: PromiseLike<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export default function InviteAcceptClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [msg, setMsg] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [isEmailMismatch, setIsEmailMismatch] = useState(false);
  const [needsRelogin, setNeedsRelogin] = useState(false);
  const [mailSent, setMailSent] = useState(false);
  const [inviteInfo, setInviteInfo] = useState<InviteInfo | null>(null);
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [currentUserEmail, setCurrentUserEmail] = useState<string | null>(null);
  const [loadTimeoutWarning, setLoadTimeoutWarning] = useState(false);
  const startedRef = useRef(false);

  /** ログイン済みユーザーとして受諾（Bearer 必須。招待は HttpOnly Cookie から読まれる） */
  async function acceptWithSession(accessToken: string) {
    setSubmitting(true);
    setError('');

    try {
      const { ok, data } = await fetchJson(
        '/api/invites/complete',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({}),
        },
        ACCEPT_TIMEOUT_MS
      );

      if (!ok) {
        if (data?.error === 'email_mismatch') setIsEmailMismatch(true);
        if (data?.error === 'unauthorized') setNeedsRelogin(true);
        setError(inviteErrorMessage(data));
        return;
      }

      setMsg('所属の登録が完了しました。まもなくホームへ移動します。');
      setTimeout(() => {
        router.replace('/');
      }, 2000);
    } catch (e: any) {
      console.error('[invite/accept] accept request failed:', e?.name || 'unknown');
      setError('所属の登録に失敗しました。もう一度お試しください。');
    } finally {
      setSubmitting(false);
    }
  }

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    // 旧形式のリンク（?token=）は、サーバーで Cookie に移してから受諾画面へ戻す（URL からトークンを消す）
    const legacyToken = (searchParams?.get('token') ?? '').trim();
    if (legacyToken) {
      window.location.replace(`/api/invites/handoff?token=${encodeURIComponent(legacyToken)}`);
      return;
    }

    const fragmentToken = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token')?.trim() ?? '';
    if (fragmentToken) {
      // URL fragments are not sent in HTTP requests. Remove it before exchanging
      // the token for an HttpOnly cookie, then continue through the usual flow.
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }

    const urlError = searchParams?.get('error') ?? '';
    if (urlError) {
      setError(inviteErrorMessage({ error: urlError }));
      setCheckingAuth(false);
      return;
    }

    const warnTimer = setTimeout(() => setLoadTimeoutWarning(true), 10000);

    // StrictMode は effect を二重に実行する。結果を捨てる cleanup は置かず、初回の実行で必ず画面を確定させる
    (async () => {
      try {
        if (fragmentToken) {
          const { ok: handoffOk, data: handoffData } = await fetchJson(
            '/api/invites/handoff',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token: fragmentToken }),
            },
            LOAD_TIMEOUT_MS
          );
          if (!handoffOk) {
            setError(inviteErrorMessage(handoffData));
            return;
          }
        }

        const { ok, data } = await fetchJson('/api/invites/info', { cache: 'no-store' }, LOAD_TIMEOUT_MS);

        if (!ok) {
          setError(inviteErrorMessage(data));
          return;
        }

        const info: InviteInfo = {
          email: data.email,
          companyId: data.companyId,
          companyName: data.companyName,
          role: data.role,
          expiresAt: data.expiresAt,
        };
        setInviteInfo(info);

        let sessionResult;
        try {
          sessionResult = await withTimeout(supabase.auth.getSession(), SESSION_TIMEOUT_MS);
        } catch {
          setError('ログイン状態の確認に失敗しました。ページを開き直してください');
          return;
        }
        const session = sessionResult.data.session;

        if (!session?.access_token) return;

        const sessionEmail = session.user?.email ?? '';
        setCurrentUserEmail(sessionEmail);

        if (sessionEmail.toLowerCase() !== info.email.toLowerCase()) {
          setIsEmailMismatch(true);
          return;
        }

        setCheckingAuth(false);
        await acceptWithSession(session.access_token);
      } catch (e: unknown) {
        console.error('[invite/accept] failed to load invite:', e instanceof Error ? e.name : 'unknown');
        setError('招待情報の読み込みに失敗しました。ページを開き直してください');
      } finally {
        clearTimeout(warnTimer);
        setCheckingAuth(false);
      }
    })();
    // 初回マウントでのみ実行する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLogout = async () => {
    try {
      await clearInviteCookie();
      await supabase.auth.signOut({ scope: 'global' });
      router.replace('/login');
    } catch (e) {
      console.error('Logout failed:', e);
    }
  };

  /** 招待は HttpOnly Cookie に保持されているため、戻り先には招待 URL を含めない */
  const goToLogin = () => {
    router.push(`/login?redirect_to=${encodeURIComponent('/invite/accept')}`);
  };

  const handlePasswordSubmit = async () => {
    if (!inviteInfo) return;

    if (!password.trim()) {
      setError('パスワードを入力してください');
      return;
    }
    if (password.length < 8) {
      setError('パスワードは8文字以上である必要があります');
      return;
    }
    if (password !== passwordConfirm) {
      setError('パスワードが一致しません');
      return;
    }

    setSubmitting(true);
    setError('');

    try {
      const res = await fetch('/api/invites/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(inviteErrorMessage(data));
        return;
      }

      // 既存・新規のどちらでも同じ応答。確認メールを送ったので、メールのリンクかログインで進めてもらう
      setPassword('');
      setPasswordConfirm('');
      setMailSent(true);
    } catch (e: any) {
      console.error('[invite/accept] password submit failed:', e?.name || 'unknown');
      setError('パスワード設定に失敗しました。もう一度お試しください。');
    } finally {
      setSubmitting(false);
    }
  };

  if (checkingAuth) {
    return (
      <main className="mx-auto max-w-md p-6">
        <div className="flex flex-col items-center justify-center py-12">
          <h1 className="mb-4 text-xl font-bold text-gray-800">招待内容を確認しています...</h1>

          <div className="mb-6 flex justify-center">
            <div className="h-10 w-10 animate-spin rounded-full border-4 border-gray-200 border-t-gray-900"></div>
          </div>

          <p className="text-sm text-gray-600 text-center">
            数秒かかる場合があります。この画面を閉じずにお待ちください。
          </p>

          {loadTimeoutWarning && (
            <div className="mt-6 rounded-lg border border-caution/30 bg-caution-soft p-3 text-sm text-caution">
              <p className="font-semibold">時間がかかっています</p>
              <p className="mt-1 text-xs">再読み込みせず、しばらくお待ちください。</p>
            </div>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="mb-6 text-2xl font-bold">招待を受け入れる</h1>

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-red-800 text-sm space-y-3">
          <p className="whitespace-pre-wrap">❌ {error}</p>

          {isEmailMismatch && (
            <div className="border-t border-red-200 pt-3 space-y-2">
              <p className="font-semibold text-red-900">対応方法：</p>
              <ol className="list-decimal list-inside space-y-1 text-xs">
                <li>以下のボタンでログアウト</li>
                <li>招待されたメールアドレスでログイン</li>
                <li>招待リンクを再度開く</li>
              </ol>
              <button
                onClick={handleLogout}
                className="mt-3 w-full rounded bg-red-600 px-3 py-2 text-white text-sm hover:bg-red-700"
              >
                ログアウト
              </button>
            </div>
          )}

          {needsRelogin && (
            <button
              onClick={goToLogin}
              className="w-full rounded-md bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-black/90"
            >
              ログイン画面へ進む
            </button>
          )}
        </div>
      )}

      {mailSent && (
        <div className="mb-4 space-y-6 rounded-lg border border-bluegray-light bg-success-soft p-6 text-success">
          <div className="space-y-3">
            <p className="text-xl font-bold">✅ 確認メールを送信しました</p>
            <p className="text-base leading-relaxed">メールをご確認ください。届いたメール内のリンクをクリックすると、登録手続きが進みます。</p>
            <p className="text-xs text-gray-600">メールが届かない場合は、迷惑メールフォルダをご確認ください。</p>
          </div>
          <div className="border-t pt-4">
            <p className="text-xs leading-relaxed text-gray-600">
              既にメール認証がお済みの方は、以前設定したパスワードで
              <button
                type="button"
                onClick={goToLogin}
                className="cursor-pointer underline font-semibold text-gray-900 hover:text-black"
              >
                ログインしてください
              </button>
            </p>
          </div>
        </div>
      )}

      {msg && (
        <div className="mb-4 space-y-3 rounded-lg border border-bluegray-light bg-success-soft p-3 text-success text-sm">
          <p>✅ {msg}</p>
          {!currentUserEmail && (
            <button
              onClick={goToLogin}
              className="w-full rounded-md bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-black/90"
            >
              ログインへ進む
            </button>
          )}
        </div>
      )}

      {submitting && currentUserEmail && (
        <p className="mb-4 text-sm text-gray-600">所属を登録しています…</p>
      )}

      {/* 未ログイン時：招待内容とパスワード設定（新規の方）／ログイン（既存の方） */}
      {inviteInfo && !currentUserEmail && !msg && !mailSent && !submitting && (
        <div className="mb-6 space-y-4">
          <div className="rounded-lg bg-blue-50 p-4 border border-blue-200">
            <p className="text-sm text-gray-600">
              <span className="font-semibold">メールアドレス：</span> {inviteInfo.email}
            </p>
            <p className="text-sm text-gray-600 mt-2">
              <span className="font-semibold">会社：</span> {inviteInfo.companyName}
            </p>
            <p className="text-sm text-gray-600 mt-2">
              <span className="font-semibold">権限：</span> {inviteInfo.role}
            </p>
          </div>

          <div className="space-y-3">
            <p className="text-xs text-gray-600">
              アカウントをお持ちでない方は、新しいパスワードを設定してください。確認メールをお送りします。
            </p>
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">新しいパスワード</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="8文字以上"
                className="w-full rounded-md border px-3 py-2 text-sm"
                disabled={submitting}
              />
              {password && password.length < 8 && (
                <p className="text-xs text-red-600 mt-1">8文字以上である必要があります</p>
              )}
            </div>

            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">パスワード（確認）</label>
              <input
                type="password"
                value={passwordConfirm}
                onChange={(e) => setPasswordConfirm(e.target.value)}
                placeholder="パスワードを再入力"
                className="w-full rounded-md border px-3 py-2 text-sm"
                disabled={submitting}
              />
              {password && passwordConfirm && password !== passwordConfirm && (
                <p className="text-xs text-red-600 mt-1">パスワードが一致しません</p>
              )}
            </div>

            <button
              onClick={handlePasswordSubmit}
              disabled={
                submitting ||
                !password ||
                !passwordConfirm ||
                password !== passwordConfirm ||
                password.length < 8
              }
              className="w-full rounded-md bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-black/90 disabled:opacity-50"
            >
              {submitting ? '送信中…' : '確認メールを送る'}
            </button>

            <div className="border-t pt-3 text-center">
              <p className="mb-2 text-xs text-gray-600">既にアカウントをお持ちの方</p>
              <button
                onClick={goToLogin}
                className="w-full rounded-md border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50"
              >
                ログインして招待を受け入れる
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ログイン済みで招待メールと一致しない場合 */}
      {currentUserEmail && inviteInfo && currentUserEmail.toLowerCase() !== inviteInfo.email.toLowerCase() && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-red-800 text-sm space-y-3">
          <p>
            ログインしているメールアドレス（{currentUserEmail}）が招待メール（{inviteInfo.email}）と一致しません。
          </p>
          <button
            onClick={handleLogout}
            className="w-full rounded bg-red-600 px-3 py-2 text-white text-sm hover:bg-red-700"
          >
            ログアウトして再度ログイン
          </button>
        </div>
      )}
    </main>
  );
}

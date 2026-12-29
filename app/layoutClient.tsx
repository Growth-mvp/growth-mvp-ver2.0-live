// /app/layoutClient.tsx
'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Sidebar from '@/components/Sidebar';
import CEOChatPanel from '@/components/CEOChatPanel';
import GptLiveLifecycle from '@/components/GptLiveLifecycle';
import PersonalProfileIntro from '@/components/personalProfile/PersonalProfileIntro';
import {
  supabase,
  safeGetSession,
  getCompanyIdFromCookie,
  setCompanyIdCookie,
  clearCompanyIdCookie,
  isValidUUID,
} from '@/utils/supabase/client';
import { useUserStore } from '@/store/userStore';
import { useSelectedProjectStore } from '@/lib/stage5/selectedProjectStore';
import { CEO_CHAT_END_EVENT } from '@/store/ceoChatStore';
import MfaGate from '@/components/MfaGate';
import { useStrategyStore, type StrategyState } from '@/store/strategyStore';
import { CompanyProvider } from '@/context/CompanyContext';
import { pickCurrentMembership } from '@/lib/companyMembership';
import CeoPanelResizeHandle from '@/components/CeoPanelResizeHandle';
import { CeoDrawerCloseContext } from '@/components/CeoDrawerCloseContext';
import { AiProcessingDock } from '@/components/ui/AiProcessingStatus';
import {
  CEO_PANEL_DOCK_MIN_VIEWPORT,
  CEO_PANEL_OPEN_STORAGE_KEY,
  CEO_PANEL_WIDTH_DEFAULT,
  CEO_PANEL_WIDTH_STORAGE_KEY,
  displayedCeoPanelWidth,
  parseStoredCeoPanelWidth,
  restoredCeoPanelOpen,
} from '@/lib/layout/ceoPanelWidth';

/* ================================
 * ルート判定
 * ============================== */
const AUTH_PREFIXES = [
  '/login',
  '/register',
  '/signup',
  '/signup-admin',
  '/auth',
  '/auth/callback',
  '/auth/welcome',
  '/invite', // ← 招待トークン方式の accept フロー（provision 不要）
  '/404',
  '/terms',
  '/privacy',
  '/contact',
];
const isAuthPath = (p?: string | null) => !!p && AUTH_PREFIXES.some((x) => p.startsWith(x));
const isAdminPath = (p?: string | null) => !!p && p.startsWith('/admin');

/* ================================
 * 全削除フラグ（再生成ブロック）
 * ============================== */
const DELETION_FLAG_KEY = '__deleting_company__';
function isCompanyDeleting(companyId?: string) {
  try {
    const v = localStorage.getItem(DELETION_FLAG_KEY);
    return companyId ? v === companyId : !!v;
  } catch {
    return false;
  }
}

/* ================================
 * デバッグ
 * ============================== */
function exposeError(e: any) {
  if (!e) return { message: 'unknown' };
  try {
    const out: Record<string, any> = {};
    Object.getOwnPropertyNames(e).forEach((k) => (out[k] = (e as any)[k]));
    return out;
  } catch {
    return { message: String(e) };
  }
}

/**
 * ★修正：会社所属は companyId を唯一の真実にする
 */
function selectCompanyId(state: any): string | undefined {
  return state?.companyId ?? undefined;
}

/* ===========================================================
 * メインレイアウト本体
 * =========================================================== */
function LayoutInner({ children }: { children: React.ReactNode }) {

  const pathname = usePathname();
  const router = useRouter();

  /* ================================
   * User store
   * ============================== */
  const user = useUserStore((s) => s.user);
  const role = useUserStore((s) => s.role);
  const setUser = useUserStore((s) => s.setUser);
  const setRole = useUserStore((s) => s.setRole);
  const setMembership = useUserStore((s) => s.setMembership);
  const membershipLoaded = useUserStore((s) => s.membershipLoaded);
  const setMembershipLoaded = useUserStore((s) => s.setMembershipLoaded);
  const companyId = useUserStore(selectCompanyId);

  /* ================================
   * Strategy store
   * ============================== */
  const setStrategyId = useStrategyStore((s: StrategyState) => s.setStrategyId);
  const setCompanyScope = useStrategyStore((s: StrategyState) => s.setCompanyScope);

  /* ================================ */
  const mainRef = useRef<HTMLDivElement | null>(null);
  const [checking, setChecking] = useState(true);
  const [bootstrapped, setBootstrapped] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  // ★ 追加：membership読み込みがタイムアウトしたか（「ready扱い」にしないためのフラグ）
  const [bootstrapTimedOut, setBootstrapTimedOut] = useState(false);

  const initInFlight = useRef(false);
  const memInFlight = useRef(false);
  const provisionInFlight = useRef(false);
  const lastProvisionForCompany = useRef<string | null>(null);
  const cleaned = useRef(false);
  const routedRef = useRef(false);
  const prevUserIdRef = useRef<string | null>(null);

  // ★ TASK A: membership retry & abort tracking
  const memRetryCount = useRef(0);
  const memAbortController = useRef<AbortController | null>(null);

  // 会社ごとの refetch 実行済み
  const refetchRanForCompany = useRef<string | null>(null);
  // ★ Recovery Refetch（strategyId 欠損時）実行済み
  const recoveryRefetchTriedForCompany = useRef<string | null>(null);

  // 現在の access token
  const accessTokenRef = useRef<string | null>(null);

  /* ================================
   * デバッグマーカー
   * ============================== */
  useEffect(() => {
    const g = window as any;
    if (!g.__STRATEGY_STORE_GETSTATE__) {
      g.__STRATEGY_STORE_GETSTATE__ = useStrategyStore.getState;
      console.log('[layout] store marker set');
    }
  }, []);

  /* ================================
   * Rehydrate ガード
   * ============================== */
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      if (!cleaned.current) setHydrated(true);
    });
    return () => cancelAnimationFrame(id);
  }, []);

  /* ================================
   * 事前ルートプリフェッチ
   * ============================== */
  useEffect(() => {
    router.prefetch('/login');
    router.prefetch('/');
    router.prefetch('/auth/welcome');
  }, [router]);

  /* ================================
   * スクロール復元無効化
   * ============================== */
  useEffect(() => {
    const prev = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    return () => {
      window.history.scrollRestoration = prev;
    };
  }, []);

  /* ================================
   * ルート遷移ごとに main をトップへ & ドロワー閉じ
   * ============================== */
  const [openLeft, setOpenLeft] = useState(false);

  // ★ CEO Panel トグル管理（hydration mismatch 対策）
  const [mounted, setMounted] = useState(false);
  const [ceoPanelOpen, setCeoPanelOpen] = useState(false);
  useEffect(() => useSelectedProjectStore.subscribe((state, previous) => {
    if (state.meetingCapture && state.meetingCapture !== previous.meetingCapture &&
      window.innerWidth < CEO_PANEL_DOCK_MIN_VIEWPORT) setCeoPanelOpen(true);
  }), []);
  const [isDocked, setIsDocked] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [ceoPanelWidth, setCeoPanelWidth] = useState(CEO_PANEL_WIDTH_DEFAULT);
  const [ceoPanelResizing, setCeoPanelResizing] = useState(false);
  const [drawerCloseVisible, setDrawerCloseVisible] = useState(false);
  const drawerCloseControl = useMemo(() => ({ setVisible: setDrawerCloseVisible }), []);

  useEffect(() => {
    const el = mainRef.current;
    if (el) {
      requestAnimationFrame(() => {
        el.scrollTo({ top: 0, left: 0, behavior: 'auto' });
        requestAnimationFrame(() => {
          el.scrollTo({ top: 0, left: 0, behavior: 'auto' });
        });
      });
    }
    setOpenLeft(false);
  }, [pathname]);

  useEffect(() => {
    if (!openLeft) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenLeft(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openLeft]);

  // ★ mounted フラグを立てる（client-side only）
  useEffect(() => {
    setMounted(true);
  }, []);

  // ★ localStorage から CEO panel 初期状態を復元 + screen size 監視
  useEffect(() => {
    if (!mounted) return;

    try {
      setCeoPanelOpen(restoredCeoPanelOpen(localStorage.getItem(CEO_PANEL_OPEN_STORAGE_KEY), window.innerWidth));
    } catch {
      setCeoPanelOpen(false);
    }

    // 1280px以上は中央画面の右側に常設（ドック）、未満はオーバーレイ
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
      setIsDocked(window.innerWidth >= CEO_PANEL_DOCK_MIN_VIEWPORT);
    };

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [mounted]);

  // ★ 狭い画面の開閉状態のみ保存する（1280px以上は常設のため保存しない）
  useEffect(() => {
    if (mounted && !isDocked) {
      try {
        localStorage.setItem(CEO_PANEL_OPEN_STORAGE_KEY, JSON.stringify(ceoPanelOpen));
      } catch {
        // localStorage 利用不可の場合は無視
      }
    }
  }, [ceoPanelOpen, isDocked, mounted]);

  // ★ 右パネル幅の復元（画面遷移はこのレイアウトが保持するため、遷移後も維持される）
  useEffect(() => {
    if (!mounted) return;
    try {
      setCeoPanelWidth(
        parseStoredCeoPanelWidth(localStorage.getItem(CEO_PANEL_WIDTH_STORAGE_KEY), window.innerWidth)
      );
    } catch {
      // localStorage 利用不可の場合は既定幅
    }
  }, [mounted]);

  const commitCeoPanelWidth = (width: number) => {
    setCeoPanelWidth(width);
    try {
      localStorage.setItem(CEO_PANEL_WIDTH_STORAGE_KEY, String(width));
    } catch {
      // localStorage 利用不可の場合は保存しない
    }
  };

  // ★ 1280px以上は右パネルを常設する（開閉操作は持たない）。表示幅は中央画面の最低幅に応じて制限する
  const ceoPanelDocked = mounted && isDocked;
  const panelWidthPx =
    isDocked && viewportWidth > 0 ? displayedCeoPanelWidth(ceoPanelWidth, viewportWidth) : ceoPanelWidth;

  /* ================================
   * 1) セッション初期確認 + access_token 取得
   * ============================== */
  useEffect(() => {
    if (initInFlight.current) return;
    initInFlight.current = true;
    const ac = new AbortController();
    const { signal } = ac;

    const finishChecking = () => {
      if (!cleaned.current) setChecking(false);
    };

    const bootstrapSession = async () => {
      try {
        const { data: sres, error: serr } = await safeGetSession();
        if (signal.aborted) return;

        if (serr && (serr as any)?.status !== 400) {
          console.warn('[init] getSession error:', exposeError(serr));
        }

        const session = sres?.session ?? null;
        if (!session) {
          accessTokenRef.current = null;
          if (!cleaned.current) {
            setUser(null);
            setRole(null);
            setMembership({ companyId: undefined, departmentId: undefined });
            setStrategyId(null);
            setBootstrapped(false);
            setBootstrapTimedOut(false);
          }
          // ★ ログアウト時は company_id Cookie もクリア
          try {
            clearCompanyIdCookie();
          } catch {}
          if (!isAuthPath(pathname) && !routedRef.current) {
            routedRef.current = true;
            router.replace('/login');
          }
          return;
        }

        accessTokenRef.current = session.access_token ?? null;

        // ★追加：ログイン確立時に一旦 company cookie をクリア（前ユーザー残骸対策）
        //   → membership取得時にのみ setCompanyIdCookie で再同期する
        try {
          clearCompanyIdCookie();
        } catch {}

        const uid = session.user.id;
        const email = session.user.email ?? '';
        if (!cleaned.current) {
          setUser({ id: uid, email, name: '', role: 'member' });
          setMembershipLoaded(false);
          // membership 再ロード局面
          setBootstrapped(false);
          setBootstrapTimedOut(false);
        }
      } finally {
        finishChecking();
      }
    };

    bootstrapSession();

    // onAuthStateChange で token を維持
    const { data: authListener } = supabase.auth.onAuthStateChange((_evt, sess) => {
      if (signal.aborted) return;

      if (!sess?.user) {
        accessTokenRef.current = null;
        if (!cleaned.current) {
          setUser(null);
          setRole(null);
          setMembership({ companyId: undefined, departmentId: undefined });
          setStrategyId(null);
          setBootstrapped(false);
          setBootstrapTimedOut(false);
        }
        // ★ ログアウト時は company_id Cookie もクリア
        try {
          clearCompanyIdCookie();
        } catch {}
        if (!isAuthPath(pathname) && !routedRef.current) {
          routedRef.current = true;
          router.replace('/login');
        }
        return;
      }

      accessTokenRef.current = sess.access_token ?? null;

      const currentUserId = sess.user.id;

      // ★追加：ユーザーが切り替わった場合のみ membership を reset する
      if (prevUserIdRef.current && prevUserIdRef.current !== currentUserId) {
        try {
          clearCompanyIdCookie();
        } catch {}

        if (!cleaned.current) {
          setUser({ id: currentUserId, email: sess.user.email ?? '', name: '', role: 'member' });
          setMembershipLoaded(false);
          setBootstrapped(false);
          setBootstrapTimedOut(false);
        }
      }

      prevUserIdRef.current = currentUserId;
    });

    return () => {
      cleaned.current = true;
      ac.abort();
      authListener?.subscription?.unsubscribe?.();
      initInFlight.current = false;
    };
  }, [pathname, router, setMembership, setRole, setStrategyId, setUser]);

  /* ================================
   * 2) membership 読み込み + Cookie 同期（company_id 統一化の要）
   * ============================== */
  useEffect(() => {
    if (!user?.id) return;
    if (membershipLoaded) return;
    if (memInFlight.current) return;
    memInFlight.current = true;

    const RETRY_DELAYS = [500, 1000, 2000]; // Exponential backoff in ms
    const MAX_RETRIES = 3;
    const HARD_TIMEOUT = 6000; // 6 seconds per attempt

    const attemptLoadMembership = async (): Promise<void> => {
      const attempt = memRetryCount.current + 1;
      console.log(`[membership] attempt ${attempt}/${MAX_RETRIES} start`, { userId: user.id });

      // Create new AbortController for this attempt
      const ac = new AbortController();
      memAbortController.current = ac;
      const { signal } = ac;

      // Hard timeout - abort the request after HARD_TIMEOUT ms
      const timeoutId = setTimeout(() => {
        if (!signal.aborted) {
          console.warn(`[membership] attempt ${attempt} timeout at ${HARD_TIMEOUT}ms - aborting`);
          ac.abort();
        }
      }, HARD_TIMEOUT);

      try {
        const { data: memberships, error, status } = await supabase
          .from('company_members')
          .select('company_id, role, department_id, created_at, companies(deleted_at)')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false })
          .abortSignal(signal);
        const selectedCid = getCompanyIdFromCookie();
        const data = pickCurrentMembership(memberships, selectedCid);

        clearTimeout(timeoutId);

        // Check if aborted
        if (signal.aborted) {
          console.log(`[membership] attempt ${attempt} aborted - checking retry`);
          throw new DOMException('The operation was aborted', 'AbortError');
        }

        // Handle error response
        if (error) {
          if (status && status !== 406) {
            console.warn(`[membership] attempt ${attempt} error:`, {
              message: error.message,
              status,
              code: error.code,
            });
          }

          // Non-retryable: 401, 403 only
          if (status && [401, 403].includes(status)) {
            console.log(`[membership] attempt ${attempt} non-retryable status ${status} - stopping`);
            if (!cleaned.current) {
              setMembership({ companyId: undefined, departmentId: undefined });
              setRole('member');
              setBootstrapTimedOut(false);
              setBootstrapped(true); // Success path (no membership)
            }
            // ★追加：所属が確定的に無いなら cookie を必ずクリア
            try {
              clearCompanyIdCookie();
            } catch {}
            return;
          }

          // Retryable error - throw to trigger retry
          throw error;
        }

        // Success: No membership found
        if (!data) {
          console.log(`[membership] attempt ${attempt} ok - no membership found`);
          if (!cleaned.current) {
            setMembership({ companyId: undefined, departmentId: undefined });
            setRole('member');
            setBootstrapTimedOut(false);
            setMembershipLoaded(true);
            setBootstrapped(true);
          }
          // ★追加：所属が無いなら cookie を必ずクリア（残骸で provision が走るのを防ぐ）
          try {
            clearCompanyIdCookie();
          } catch {}
          return;
        }

        // Success: Membership found
        const cid = (data.company_id ?? '') as string | undefined;
        const cidNorm = cid && isValidUUID(cid) ? cid : undefined;

        console.log(`[membership] attempt ${attempt} ok - membership found`, {
          companyId: cidNorm,
          role: data.role,
        });

        if (!cleaned.current) {
          setMembership({ companyId: cidNorm, departmentId: data.department_id ?? undefined });
          setRole((data.role as 'admin' | 'manager' | 'member') ?? 'member');
        }

        // ★ Cookie同期：membership が優先。差分があれば上書き
        if (cidNorm) {
          const cookieCid = getCompanyIdFromCookie();
          if (cookieCid !== cidNorm) {
            try {
              setCompanyIdCookie(cidNorm);
              console.log(`[membership] cookie synced to ${cidNorm}`);
            } catch (e) {
              console.warn('[membership] cookie sync failed:', e);
            }
          }
        } else {
          // company_id が不正なら cookie をクリア
          try {
            clearCompanyIdCookie();
          } catch {}
        }

        // ★ Success - mark as bootstrapped
        if (!cleaned.current) {
          setBootstrapTimedOut(false);
          setMembershipLoaded(true);
          setBootstrapped(true);
        }
      } catch (err: any) {
        clearTimeout(timeoutId);

        // Check if this was an abort
        const isAbort = err?.name === 'AbortError' || signal.aborted;

        if (isAbort) {
          console.log(`[membership] attempt ${attempt} aborted`);
        } else {
          console.warn(`[membership] attempt ${attempt} error:`, {
            name: err?.name,
            message: err?.message,
            code: err?.code,
          });
        }

        // Determine if we should retry
        memRetryCount.current++;

        if (memRetryCount.current < MAX_RETRIES) {
          const delay = RETRY_DELAYS[memRetryCount.current - 1];
          console.log(`[membership] retry wait ${delay}ms before attempt ${memRetryCount.current + 1}`);

          await new Promise((resolve) => setTimeout(resolve, delay));

          // Check if still valid to retry
          if (!cleaned.current && user?.id) {
            return attemptLoadMembership(); // Recursive retry
          }
        } else {
          // Final failure after all retries
          console.error(`[membership] final fail after ${MAX_RETRIES} attempts`);
          if (!cleaned.current) {
            setMembership({ companyId: undefined, departmentId: undefined });
            setRole('member');
            setBootstrapped(false); // ★ CRITICAL: Don't mark as bootstrapped
            setBootstrapTimedOut(true); // Show timeout message
          }
        }
      }
    };

    // Start the first attempt
    attemptLoadMembership().finally(() => {
      memInFlight.current = false;
      memAbortController.current = null;
    });

    // Cleanup function
    return () => {
      if (memAbortController.current) {
        memAbortController.current.abort();
        memAbortController.current = null;
      }
      memInFlight.current = false;
    };
  }, [user?.id, membershipLoaded, setMembership, setRole, setMembershipLoaded]);

  /* ================================
   * 2.3) companyId → StrategyStore scope反映（早期）
   * ============================== */
  useEffect(() => {
    if (!bootstrapped) return;

    const currentCompanyId = useStrategyStore.getState().companyId;

    const deleting = companyId ? isCompanyDeleting(companyId) : false;
    if (deleting) {
      setCompanyScope(null);
      setStrategyId(null);
      return;
    }

    // ★ FIX: 同一 companyId に対して setCompanyScope を再実行しない（strategyId reset 防止）
    if (currentCompanyId === companyId) {
      console.log('[layoutClient] setCompanyScope skip - same company', { companyId });
      return;
    }

    if (companyId) {
      console.log('[layoutClient] setCompanyScope call - company changed', { currentCompanyId, nextCompanyId: companyId });
      setCompanyScope(companyId);
    } else {
      console.log('[layoutClient] setCompanyScope clear - no company');
      setCompanyScope(null);
      setStrategyId(null);
    }
  }, [bootstrapped, companyId, setCompanyScope, setStrategyId]);

  /* ================================
   * 2.3.5) Recovery Refetch フラグのリセット（companyId 変更時）
   * ============================== */
  useEffect(() => {
    // companyId が変わったら recovery フラグをリセット
    recoveryRefetchTriedForCompany.current = null;
  }, [companyId]);

  /* ================================
   * 2.4) 会社スコープ確定後の refetch（1社につき1回）
   * - 修正：membership timeout中は走らせない（暴発抑止）
   * ============================== */
  useEffect(() => {
    const authed = !!useUserStore.getState().user?.id;
    if (!bootstrapped || !companyId || !authed) {
      return;
    }
    if (!hydrated) {
      return;
    }
    if (bootstrapTimedOut) {
      return;
    }
    if (isCompanyDeleting(companyId)) {
      return;
    }
    if (isAuthPath(pathname)) {
      return;
    }

    // ★ Recovery Refetch ロジック
    // 通常 refetch 済み + strategyId がある → skip
    // 通常 refetch 済み + strategyId がない + recovery 未実施 → recovery refetch 実行
    // recovery 実施済み + strategyId がない → skip（これ以上 refetch しない）
    const strategyId = useStrategyStore.getState().strategyId;
    if (refetchRanForCompany.current === companyId) {
      // 通常 refetch は済んでいる
      if (strategyId) {
        // strategyId がある → skip
        return;
      }
      // strategyId がない → recovery を検討
      if (recoveryRefetchTriedForCompany.current === companyId) {
        // recovery 実施済み → skip
        return;
      }
      // recovery 未実施 → 1 回だけ recovery を実行
      recoveryRefetchTriedForCompany.current = companyId;
      // 以下で refetch を実行
    } else {
      // 通常 refetch 未実施
      refetchRanForCompany.current = companyId;
    }

    requestAnimationFrame(async () => {
      try {
        const { data: authData } = await supabase.auth.getUser();
        const actualUserId = authData?.user?.id ?? 'unknown';
        const storeUserId = useUserStore.getState().user?.id ?? 'unknown';
        console.log('[auth] login user verification', {
          actualUserId,
          storeUserId,
          match: actualUserId === storeUserId,
          companyId,
        });

        await useStrategyStore.getState().refetchFromServer();
      } catch (e) {
        console.warn('[layout] refetchFromServer failed:', e);
      }
    });
  }, [bootstrapped, companyId, hydrated, pathname, bootstrapTimedOut]);

  /* ================================
   * 2.5) strategyId provision（Bearer 付与 & 未ログイン/無トークン時は実行しない）
   *     + Cookie 同期（プロビジョン側が companyId を返した場合）
   * ============================== */
  useEffect(() => {
    const onAuthScene = isAuthPath(pathname);
    if (!bootstrapped) return;

    // ★ FIX: refetchFromServer で strategyId が復元された場合は provision をスキップ
    // refetchFromServer は既に strategy_data を取得・作成し strategyId を restore している
    const strategyId = useStrategyStore.getState().strategyId;
    if (strategyId) {
      // strategyId が存在 → refetch で復元済み → provision 不要
      return;
    }

    // 会社変更で記録リセット
    if (lastProvisionForCompany.current && lastProvisionForCompany.current !== (companyId ?? null)) {
      lastProvisionForCompany.current = null;
    }

    // 削除中は抑止
    if (companyId && isCompanyDeleting(companyId)) {
      if (!provisionInFlight.current) {
        console.log('[layout] skip provision (deleting company in progress):', companyId);
        setStrategyId(null);
      }
      return;
    }

    // 認証フロー（/auth, /invite/accept など）では provision を実行しない
    if (onAuthScene) {
      if (pathname?.startsWith('/invite/accept')) {
        console.log('[layout] skip provision (on invite accept page, no provision needed)', pathname);
      }
      return;
    }

    const authed = !!useUserStore.getState().user?.id;
    const accessToken = accessTokenRef.current;

    if (!authed || !companyId) {
      setStrategyId(null);
      return;
    }
    if (!accessToken) return;
    if (provisionInFlight.current) return;
    if (lastProvisionForCompany.current === companyId) return;

    provisionInFlight.current = true;
    const ac = new AbortController();
    const { signal } = ac;

    (async () => {
      try {
        const res = await fetch('/api/companies/provision', {
          method: 'POST',
          signal,
          credentials: 'include',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        });

        let json: any = null;
        try {
          json = await res.json();
        } catch {
          json = null;
        }
        if (signal.aborted) return;

        // ★重要：needs_membership はここで止血（無限リトライ/残骸cookieを止める）
        if (!res.ok && (json?.code === 'needs_membership' || json?.error === 'needs_membership')) {
          console.info('[layout] provision denied: needs_membership -> clear company scope', { status: res.status });
          try {
            clearCompanyIdCookie();
          } catch {}
          useUserStore.getState().setMembership({ companyId: undefined, departmentId: undefined });
          setStrategyId(null);
          lastProvisionForCompany.current = null;
          return;
        }

        if (res.ok && json?.ok) {
          const srvCid: string | undefined = isValidUUID(json?.companyId) ? json.companyId : undefined;
          if (srvCid && getCompanyIdFromCookie() !== srvCid) {
            try {
              setCompanyIdCookie(srvCid);
            } catch {}
          }
          if (json.companyId && json.companyId !== companyId) {
            useUserStore.getState().setMembership({ companyId: json.companyId, departmentId: undefined });
          }
          setStrategyId(json.strategyId ?? null);
          lastProvisionForCompany.current = json.companyId ?? companyId;
        } else {
          // ★ FIX: 詳細ログ追加
          console.warn('[layout] provision response not ok:', {
            status: res.status,
            statusText: res.statusText,
            contentType: res.headers.get('content-type'),
            json_ok: json?.ok,
            json_code: json?.code,
            json_message: json?.message,
            json_details: json?.details,
            fullJson: json,
          });
          setStrategyId(null);
        }
      } catch (e) {
        if (!signal.aborted) {
          console.warn('[layout] provision failed:', {
            error: exposeError(e),
            errorMessage: (e as any)?.message,
            errorCode: (e as any)?.code,
          });
          setStrategyId(null);
        }
      } finally {
        provisionInFlight.current = false;
      }
    })();

    return () => {
      ac.abort();
      provisionInFlight.current = false;
    };
  }, [bootstrapped, companyId, pathname, setStrategyId]);

  /* ================================
   * 3) ルーティング制御
   * ============================== */
  useEffect(() => {
    if (checking) return;
    if (routedRef.current) return;

    const authed = !!user?.id;
    const onAuthScene = isAuthPath(pathname);

    if (!authed && !onAuthScene) {
      routedRef.current = true;
      router.replace('/login');
      return;
    }

    if (authed && !onAuthScene && bootstrapped && !companyId) {
      if (bootstrapTimedOut) return;

      routedRef.current = true;
      router.replace('/auth/welcome');
      return;
    }

    if (authed && isAdminPath(pathname) && bootstrapped) {
      const r = (role ?? 'member') as 'admin' | 'manager' | 'member';
      if (r !== 'admin') {
        routedRef.current = true;
        router.replace('/');
        return;
      }
    }
  }, [checking, bootstrapped, user?.id, pathname, router, role, companyId, bootstrapTimedOut]);

  /* ================================
   * 表示制御
   * ============================== */
  const hideSidebar = isAuthPath(pathname);
  const deletingNow = companyId ? isCompanyDeleting(companyId) : false;

  if (!hideSidebar && (checking || !hydrated)) {
    return <div className="grid min-h-dvh place-items-center text-sm text-gray-500">初期化中…</div>;
  }
  if (!hideSidebar && deletingNow) {
    return (
      <div className="grid min-h-dvh place-items-center text-sm text-gray-500">
        会社データを削除中です…（完了までプロビジョンと自動保存を停止）
      </div>
    );
  }

  if (!hideSidebar && user?.id && !bootstrapped && bootstrapTimedOut) {
    return (
      <div className="grid min-h-dvh place-items-center text-sm text-gray-500">
        会社所属を確認中です…（通信状況を確認して再読込してください）
      </div>
    );
  }

  const mainAreaStyle: React.CSSProperties = {
    marginLeft: !hideSidebar ? 'var(--left-w)' : undefined,
    // 1280px以上: 常設パネルの分だけ中央画面を狭める
    marginRight: !hideSidebar && ceoPanelDocked ? 'var(--right-w)' : undefined,
    // 2xl で margin-right が変わる時の smooth transition（幅のドラッグ中は追従のため無効）
    transition: ceoPanelResizing ? 'none' : 'margin-right 0.2s ease-in-out',
  };

  return (
    <CeoDrawerCloseContext.Provider value={drawerCloseControl}>
    <GptLiveLifecycle />
    <div
      className={[
        'relative min-h-dvh overflow-hidden transition-[margin]',
        'bg-white',
        '[--left-w:0]',
        // Sidebar 幅の段階化: xl以上で sidebar固定表示（iPad対応）
        // iPad portrait/landscapeではdrawer方式を使用
        'xl:[--left-w:16rem]',
        '2xl:[--left-w:18rem]',
      ].join(' ')}
      style={{ '--right-w': `${panelWidthPx}px` } as React.CSSProperties}
    >
      {/* 左サイドバー */}
      {!hideSidebar && (
        <>
          <div className="hidden xl:block fixed left-0 top-0 z-10 h-dvh w-[var(--left-w)]">
            <Sidebar />
          </div>

          {/* モバイル左ドロワー */}
          <div
            className={['xl:hidden fixed inset-0 z-40', openLeft ? 'pointer-events-auto' : 'pointer-events-none'].join(' ')}
            aria-hidden={!openLeft}
          >
            <div
              className={['absolute inset-0 bg-black/40 transition-opacity', openLeft ? 'opacity-100' : 'opacity-0'].join(' ')}
              onClick={() => setOpenLeft(false)}
            />
            <div
              className={[
                'absolute left-0 top-0 h-dvh w-[16rem] max-w-[80vw]',
                'bg-white shadow-xl border-r border-black/5',
                'transition-transform duration-200',
                openLeft ? 'translate-x-0' : '-translate-x-full',
              ].join(' ')}
            >
              <Sidebar onMobileClose={() => setOpenLeft(false)} />
            </div>
          </div>
        </>
      )}

      {/* 右AIドック（1280px以上は常設） */}
      {!hideSidebar && ceoPanelDocked && (
        <aside
          className={[
            'hidden xl:flex fixed top-0 right-0 z-20 h-dvh',
            'border-l border-bluegray-light bg-bluegray-mist',
            'shadow-[0_0_24px_rgba(0,0,0,0.04)]',
            'flex-col box-border overflow-hidden',
            'w-[var(--right-w)]',
            'transition-opacity duration-200',
          ].join(' ')}
        >
          <CeoPanelResizeHandle
            width={panelWidthPx}
            onChange={setCeoPanelWidth}
            onCommit={commitCeoPanelWidth}
            onDraggingChange={setCeoPanelResizing}
          />
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="ml-auto w-full h-full max-w-[var(--right-w)] [&>*]:w-full [&>*]:max-w-none [&>*]:ml-0">
              <CEOChatPanel />
            </div>
          </div>
        </aside>
      )}

      {/* モバイル右ドロワー（iPad対応） */}
      {!hideSidebar && !isDocked && (
        <div
          className={['xl:hidden fixed inset-0 z-40', ceoPanelOpen ? 'pointer-events-auto' : 'pointer-events-none'].join(' ')}
          aria-hidden={!ceoPanelOpen}
        >
          <div
            className={['absolute inset-0 bg-black/40 transition-opacity', ceoPanelOpen ? 'opacity-100' : 'opacity-0'].join(' ')}
            onClick={() => {
              window.dispatchEvent(new Event(CEO_CHAT_END_EVENT));
              setCeoPanelOpen(false);
            }}
          />
          <div
            className={[
              'absolute right-0 top-0 flex h-dvh w-[16rem] max-w-[90vw] flex-col sm:w-[min(var(--right-w),50vw)]',
              'bg-bluegray-mist shadow-xl border-l border-bluegray-light',
              'transition-transform duration-200',
              ceoPanelOpen ? 'translate-x-0' : 'translate-x-full',
            ].join(' ')}
          >
            {drawerCloseVisible && (
              <div className="flex shrink-0 justify-end border-b border-black/5 px-3 py-2">
                <button
                  type="button"
                  onClick={() => {
                    window.dispatchEvent(new Event(CEO_CHAT_END_EVENT));
                    setCeoPanelOpen(false);
                  }}
                  className="rounded-lg border border-black/10 bg-white px-3 py-1.5 text-sm font-medium"
                >
                  閉じる
                </button>
              </div>
            )}
            <CeoPanelResizeHandle
              className="hidden sm:block"
              width={ceoPanelWidth}
              onChange={setCeoPanelWidth}
              onCommit={commitCeoPanelWidth}
              onDraggingChange={setCeoPanelResizing}
            />
            <div className="min-h-0 flex-1 overflow-hidden">
              <div className="h-full [&>*]:w-full [&>*]:max-w-none [&>*]:ml-0">
                <CEOChatPanel />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* メイン：処理中表示はスクロールしない上端の帯に置き、本文はその下でスクロールする */}
      <div className="absolute inset-0 flex min-w-0 flex-col" style={mainAreaStyle}>
        <AiProcessingDock />
        <div
          id="app-scroll"
          ref={mainRef}
          className={[
            'relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden',
            'bg-gradient-to-b from-white to-slate-50/60',
            'p-3 sm:p-4 md:p-6 lg:p-6 pb-[calc(2rem+env(safe-area-inset-bottom))]',
            'min-w-0',
          ].join(' ')}
        >
        {!hideSidebar && (
          <div className="xl:hidden sticky top-0 z-20 bg-white border-b border-black/5">
            <div className="px-3 sm:px-4 md:px-6 py-3 sm:py-3 flex items-center justify-between gap-2">
              <button
                onClick={() => setOpenLeft(true)}
                className="flex-1 h-10 rounded-xl border border-zinc-200 px-3 text-[13px] sm:text-[14px] shadow-subtle bg-white text-zinc-800 hover:bg-zinc-50 active:scale-[0.99] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
              >
                メニュー
              </button>
              <button
                onClick={() => setCeoPanelOpen(true)}
                className="flex-1 h-10 rounded-xl border border-zinc-200 px-3 text-[13px] sm:text-[14px] shadow-subtle bg-white text-zinc-800 hover:bg-zinc-50 active:scale-[0.99] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
              >
                AI経営コンサルタント
              </button>
            </div>
          </div>
        )}

        <MfaGate skip={isAuthPath(pathname)} pathname={pathname ?? ''} />
        <PersonalProfileIntro />
        {children}
        </div>
      </div>
    </div>
    </CeoDrawerCloseContext.Provider>
  );
}

/* ===========================================================
 * CompanyProviderで全体を包む
 * =========================================================== */
export default function LayoutClient({ children }: { children: React.ReactNode }) {
  return (
    <CompanyProvider>
      <LayoutInner>{children}</LayoutInner>
    </CompanyProvider>
  );
}

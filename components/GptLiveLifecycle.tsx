'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useUserStore } from '@/store/userStore';
import { useStrategyStore } from '@/store/strategyStore';
import { gptLiveSession } from '@/lib/voice/gptLiveSessionStore';

/** 画面の表示状態に関係なく、音声セッションの終了条件（企業・戦略・利用者・画面・認証）を見張る。 */
export default function GptLiveLifecycle() {
  const pathname = usePathname();
  const companyId = useUserStore((s) => s.companyId);
  const userId = useUserStore((s) => s.user?.id ?? null);
  const strategyId = useStrategyStore((s) => s.strategyId);

  useEffect(() => gptLiveSession.installEnvironmentListeners(), []);

  useEffect(() => {
    gptLiveSession.reconcile({
      companyId: companyId ?? null,
      strategyId: strategyId ?? null,
      userId,
      pathname: pathname ?? null,
    });
  }, [companyId, strategyId, userId, pathname]);

  return null;
}

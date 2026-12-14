/* 検証用の入口（トップ画面）：app/page.tsx の「最近動きのあったプロジェクト」を、実行状況の集計API（execution-summary）から描画する。 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import ExecutionPanel from '@/components/home/ExecutionPanel';
import { useStrategyStore } from '@/store/strategyStore';
import { useUserStore } from '@/store/userStore';

fetch('/__config')
  .then((r) => r.json())
  .then((cfg: { companyId?: string; strategyId?: string; departments?: unknown[] }) => {
    if (cfg.departments) {
      useStrategyStore.setState({ departments: cfg.departments, companyId: cfg.companyId, strategyId: cfg.strategyId } as never);
    }
    useUserStore.setState({ membershipVerified: true } as never);
  })
  .catch(() => undefined)
  .finally(() => {
    createRoot(document.getElementById('root')!).render(<ExecutionPanel />);
  });

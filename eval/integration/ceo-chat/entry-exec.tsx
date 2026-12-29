/* 検証用の入口（実際のSTAGE5の画面）：app/execution/page.tsx を、利用者と同じ自動保存・CEOチャットと一緒に描画する。
 * 外部への接続は、スタブ（認証・店舗・経路）だけ。施策の一覧は検証サーバーの隔離DBの内容から作る。 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import ExecutionPage from '@/app/execution/page';
import CEOChatPanel from '@/components/CEOChatPanel';
import { useAutoSave } from '@/hooks/useAutoSave';
import GlobalSidebarSaveStatus from '@/components/GlobalSidebarSaveStatus';
import { useStrategyStore } from '@/store/strategyStore';
import { useUserStore } from '@/store/userStore';

function AutoSaveHost() {
  useAutoSave({ enabled: true, requireHydrated: true, requireSession: true, debounceMs: 1200, minIntervalMs: 1500, mode: 'payload' });
  return null;
}

function App() {
  return (
    <>
      <AutoSaveHost />
      <GlobalSidebarSaveStatus />
      <ExecutionPage />
      <CEOChatPanel />
    </>
  );
}

const params = new URLSearchParams(window.location.search);
(window as unknown as Record<string, unknown>).__harnessPath = params.get('path') ?? '/execution';
(window as unknown as Record<string, unknown>).__harnessUserStore = useUserStore;

fetch('/__config')
  .then((r) => r.json())
  .then((cfg: { companyId?: string; strategyId?: string; departments?: unknown[] }) => {
    if (cfg.departments) {
      useStrategyStore.setState({ departments: cfg.departments, companyId: cfg.companyId, strategyId: cfg.strategyId } as never);
    }
  })
  .catch(() => undefined)
  .finally(() => {
    createRoot(document.getElementById('root')!).render(<App />);
  });

/* 検証用の画面：実際の CEOChatPanel と、利用者と同じ自動保存・全体保存を置く。
 * 画面の経路（?path=）と、案件の情報（/__config）は検証サーバーから受け取る。それ以外は店舗・認証・ルーターだけスタブ。 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import CEOChatPanel from '@/components/CEOChatPanel';
import { useAutoSave } from '@/hooks/useAutoSave';
import GlobalSidebarSaveStatus from '@/components/GlobalSidebarSaveStatus';
import { useStrategyStore } from '@/store/strategyStore';
import { useConsultFocusStore } from '@/store/consultFocusStore';

type Viewed = { companyId: string; strategyId: string; departmentId: string; departmentName: string; projectId: string; projectTitle: string };
(window as unknown as Record<string, unknown>).__harnessSetViewed = (v: Viewed) => {
  useConsultFocusStore.getState().setEntry('stage4-plan-document', {
    pathname: '/okr',
    stage: 4,
    section: '実行計画書',
    departmentName: v.departmentName,
    projectId: v.projectId,
    projectTitle: v.projectTitle,
    strategyId: v.strategyId,
  });
};

function AutoSaveHost() {
  useAutoSave({ enabled: true, requireHydrated: true, requireSession: true, debounceMs: 1200, minIntervalMs: 1500, mode: 'payload' });
  return null;
}

function App() {
  return (
    <>
      <AutoSaveHost />
      <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <GlobalSidebarSaveStatus />
        <CEOChatPanel />
      </div>
    </>
  );
}

const params = new URLSearchParams(window.location.search);
(window as unknown as Record<string, unknown>).__harnessPath = params.get('path') ?? '/stage1';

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

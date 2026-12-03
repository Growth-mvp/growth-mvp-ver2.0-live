/* 検証用の画面：実際の CEOChatPanel と、stage1 画面と同じ自動保存の設定を置く（それ以外は店舗・認証・ルーターだけスタブ） */
import React from 'react';
import { createRoot } from 'react-dom/client';
import CEOChatPanel from '@/components/CEOChatPanel';
import { useAutoSave } from '@/hooks/useAutoSave';
import GlobalSidebarSaveStatus from '@/components/GlobalSidebarSaveStatus';

function AutoSaveHost() {
  useAutoSave({ enabled: true, requireHydrated: true, requireSession: true, debounceMs: 1200, minIntervalMs: 1500, mode: 'payload' });
  return null;
}

createRoot(document.getElementById('root')!).render(
  <>
    <AutoSaveHost />
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
      <GlobalSidebarSaveStatus />
      <CEOChatPanel />
    </div>
  </>,
);

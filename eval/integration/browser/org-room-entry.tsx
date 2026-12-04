/* 組織変革ルームの実ブラウザ検証用（評価専用）。?view=admin で管理者の依頼一覧、それ以外で社員の画面（実際のコンポーネント）を描画する。 */
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import OrgTransformationPage from '@/app/org-transformation/page';
import SharedPage from '@/app/org-transformation/shared/page';
import UnhandledAlignmentRequestsSection from '@/components/org-alignment/UnhandledAlignmentRequestsSection';
import TopicPublicationPanel from '@/components/org-alignment/TopicPublicationPanel';
import { COMPANY_ID } from './org-room-stubs/supabaseClient';

function AdminRoom() {
  const [requestId, setRequestId] = useState<string | null>(null);
  return requestId ? <TopicPublicationPanel companyId={COMPANY_ID} requestId={requestId} /> : (
    <UnhandledAlignmentRequestsSection companyId={COMPANY_ID} onCreateTopicDraft={setRequestId} />
  );
}

const view = new URLSearchParams(window.location.search).get('view');
createRoot(document.getElementById('root')!).render(
  view === 'admin' ? <AdminRoom /> : view === 'shared' ? <SharedPage /> : <OrgTransformationPage />,
);

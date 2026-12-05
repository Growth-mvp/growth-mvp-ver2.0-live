/* 組織変革ルームの実ブラウザ検証用（評価専用）。?view=admin で管理者の依頼一覧、それ以外で社員の画面（実際のコンポーネント）を描画する。 */
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import OrgTransformationPage from '@/app/org-transformation/page';
import SharedPage from '@/app/org-transformation/shared/page';
import UnhandledAlignmentRequestsSection from '@/components/org-alignment/UnhandledAlignmentRequestsSection';
import TopicPublicationPanel from '@/components/org-alignment/TopicPublicationPanel';
import type { TopicSourceRequest } from '@/lib/orgAlignment/topicPublication';
import { StageHandoffInbox } from '@/components/org-alignment/StageHandoffs';
import { COMPANY_ID } from './org-room-stubs/supabaseClient';

function AdminRoom() {
  const [request, setRequest] = useState<TopicSourceRequest | null>(null);
  return request ? <TopicPublicationPanel companyId={COMPANY_ID} request={request} /> : (
    <UnhandledAlignmentRequestsSection companyId={COMPANY_ID} onCreateTopicDraft={setRequest} />
  );
}

const params = new URLSearchParams(window.location.search);
const pathname = window.location.pathname;
const view = params.get('view');
const stage = pathname === '/cascade' ? 'stage3' : pathname === '/okr' ? 'stage4' : null;
createRoot(document.getElementById('root')!).render(
  stage ? <StageHandoffInbox companyId={COMPANY_ID} strategyId="saved-strategy" stage={stage} selectedCandidateId={params.get('topicCandidate')} />
    : view === 'admin' ? <AdminRoom /> : view === 'shared' || pathname === '/org-transformation/shared' ? <SharedPage /> : <OrgTransformationPage />,
);

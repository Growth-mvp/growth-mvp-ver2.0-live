/* 組織変革ルームの実ブラウザ検証用（評価専用）：所属する会社と利用者（URL の as で決まる）。 */
import { COMPANY_ID, viewerUserId } from './supabaseClient';

function getState() {
  return {
    user: { id: viewerUserId(), email: null },
    companyId: COMPANY_ID,
    role: 'member',
  };
}

export function useUserStore(selector?: (state: unknown) => unknown) {
  const state = getState();
  return selector ? selector(state) : state;
}

useUserStore.getState = getState;

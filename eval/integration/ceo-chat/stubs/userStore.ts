/* 検証用：ログイン中の架空の利用者（テスト会社）。利用者IDと役割は URL（uid・role）で切り替える。既定は管理者。実際の認証には接続しない */
import { create } from 'zustand';

const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
const ROLE = params?.get('role') || 'admin';
const UID = params?.get('uid') || '00000000-0000-4000-8000-00000000a11c';

export const useUserStore = create<any>(() => ({
  companyId: '00000000-0000-4000-8000-00000000c0de',
  role: ROLE,
  isAdmin: ROLE === 'admin',
  isManager: ROLE === 'admin' || ROLE === 'manager',
  isMember: ROLE === 'member',
  hydrated: true,
  membershipLoaded: true,
  user: { id: UID, email: 'harness-user@example.test' },
  profile: null,
}));

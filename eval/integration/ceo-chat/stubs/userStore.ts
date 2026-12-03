/* 検証用：ログイン中の架空の利用者（テスト会社）。役割は URL の role（既定は admin）。実際の認証には接続しない */
import { create } from 'zustand';

const ROLE = (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('role')) || 'admin';

export const useUserStore = create<any>(() => ({
  companyId: '00000000-0000-4000-8000-00000000c0de',
  role: ROLE,
  isAdmin: ROLE === 'admin',
  isManager: ROLE === 'admin' || ROLE === 'manager',
  isMember: ROLE === 'member',
  user: { id: '00000000-0000-4000-8000-00000000a11c', email: 'harness-admin@example.test' },
  profile: null,
}));

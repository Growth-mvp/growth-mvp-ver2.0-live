/* 検証用：ログイン中の架空の利用者（管理者・会社A）。実際の認証には接続しない */
import { create } from 'zustand';

export const useUserStore = create<any>(() => ({
  companyId: '00000000-0000-4000-8000-00000000000a',
  role: 'admin',
  isAdmin: true,
  isManager: true,
  isMember: false,
  user: { id: '00000000-0000-4000-8000-0000000000a1', email: 'harness-admin@example.test' },
  profile: null,
}));

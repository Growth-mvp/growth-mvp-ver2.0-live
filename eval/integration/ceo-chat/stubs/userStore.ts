/* eslint-disable @typescript-eslint/no-explicit-any -- 検証用のスタブ・検証用の読み込みで、本番の型を持たない */
/* 検証用：ログイン中の架空の利用者（管理者・テスト会社）。実際の認証には接続しない */
import { create } from 'zustand';

export const useUserStore = create<any>(() => ({
  companyId: '00000000-0000-4000-8000-00000000c0de',
  role: 'admin',
  isAdmin: true,
  isManager: true,
  isMember: false,
  user: { id: '00000000-0000-4000-8000-00000000a11c', email: 'harness-admin@example.test' },
  profile: null,
}));

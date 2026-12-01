-- user_company_profiles の権限を最小化する（既定の権限設定で付与された TRUNCATE・REFERENCES・TRIGGER 等を取り除く）。
-- RLS は変更しない。service_role の権限は維持する（サーバーのAPIはこの権限で動く）。
-- 既存テーブル・既存データ・DB全体の既定権限は変更しない。

BEGIN;

REVOKE ALL PRIVILEGES
ON TABLE public.user_company_profiles
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
ON TABLE public.user_company_profiles
TO authenticated;

COMMIT;

-- 20261201_user_company_profiles の切り戻し。表ごと削除するため、保存済みの個人プロフィールも消える。

BEGIN;

DROP TABLE IF EXISTS public.user_company_profiles;

COMMIT;

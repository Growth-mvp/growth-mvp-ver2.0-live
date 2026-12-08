-- PoC 開始前の最終セキュリティ対応（R4・R5 と任意の強化）
-- 状態：未適用。経営者の承認後に、影響範囲の確認を経て適用する。
-- 関連：docs/reports/POC_FINAL_SECURITY_FIX_20261208.md
--
-- 1) R5：anon・authenticated の過剰な表権限（TRUNCATE・REFERENCES・TRIGGER）を外す。
--    アプリ（REST・RPC・サーバー）はこれらの権限を使わない。PostgREST は TRUNCATE を実行しない。
--    service_role と postgres の権限は変わらない。
-- 2) R4：strategy_data の UPDATE に、役割の条件（admin・manager）を RESTRICTIVE で追加する。
--    現在、authenticated には UPDATE 権限がない（表・列とも）。保存 RPC は postgres 所有の
--    SECURITY DEFINER で、RLS の影響を受けない（FORCE RLS は無効）。
-- 3) 任意：fn_is_company_admin から「会社の作成者」の条件を外す。
--    作成者 10 件は、現在すべて admin。降格された作成者が admin 扱いになる経路を閉じる。
--    影響は現時点ではない（作成者の役割は全件 admin）。

BEGIN;

-- 1) R5
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_cases FROM anon, authenticated;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_insights FROM anon, authenticated;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_insight_sources FROM anon, authenticated;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_requests FROM anon, authenticated;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_shared_topics FROM anon, authenticated;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_stage_reflection_candidates FROM anon, authenticated;

-- 2) R4：役割による更新の制限（既存の PERMISSIVE な会員の UPDATE と併せて、admin・manager に限る）
CREATE POLICY strategy_data_update_role_guard ON public.strategy_data
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.company_members m
    WHERE m.company_id = strategy_data.company_id
      AND m.user_id = auth.uid()
      AND m.role = ANY (ARRAY['admin'::text, 'manager'::text])
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.company_members m
    WHERE m.company_id = strategy_data.company_id
      AND m.user_id = auth.uid()
      AND m.role = ANY (ARRAY['admin'::text, 'manager'::text])
  ));

-- 3) 任意：作成者の条件を外す（現行の定義と同じ戻り値・引数・search_path を維持する）
CREATE OR REPLACE FUNCTION public.fn_is_company_admin(c_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from company_members m
    where m.company_id = c_id and m.user_id = auth.uid() and m.role = 'admin'
  );
$function$;

COMMIT;

-- ============================================================
-- 事後確認（読み取りのみ。適用後に実行）
-- ============================================================
-- SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
--  WHERE table_schema='public' AND grantee IN ('anon','authenticated')
--    AND privilege_type IN ('TRUNCATE','REFERENCES','TRIGGER');       -- 0 件のはず
-- SELECT policyname, permissive, cmd FROM pg_policies
--  WHERE schemaname='public' AND tablename='strategy_data' AND policyname='strategy_data_update_role_guard';
-- SELECT has_table_privilege('authenticated','public.strategy_data','UPDATE');   -- false のまま
-- SELECT pg_get_functiondef('public.fn_is_company_admin'::regproc);

-- ============================================================
-- 切り戻し（問題が出た場合のみ。経営者の承認を得てから実行）
-- 実行可能な切り戻しは 20261208_final_security_hardening_rollback.sql を使う。以下は同内容の説明。
-- ============================================================
-- BEGIN;
-- DROP POLICY IF EXISTS strategy_data_update_role_guard ON public.strategy_data;
-- GRANT TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_cases, public.org_alignment_insights,
--   public.org_alignment_insight_sources, public.org_alignment_requests, public.org_alignment_shared_topics,
--   public.org_alignment_stage_reflection_candidates TO anon, authenticated;
-- -- fn_is_company_admin は、適用前の定義（作成者の条件を含む）を
-- --   docs/reports/POC_FINAL_SECURITY_FIX_20261208.md の「切り戻し用の定義」から戻す。
-- COMMIT;

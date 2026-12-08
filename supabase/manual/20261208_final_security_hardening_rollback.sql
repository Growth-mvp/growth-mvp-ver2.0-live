-- 20261208_final_security_hardening.sql の切り戻し（適用前の本番の状態に戻す）
-- 適用前の本番から読み取りで取得した定義（pg_get_functiondef の出力）を、そのまま戻す。
-- 承認を得てから実行する。対象は同じ 3 項目のみ。

BEGIN;

-- 2) R4 の追加ポリシーを削除（適用前は存在しない）
DROP POLICY IF EXISTS strategy_data_update_role_guard ON public.strategy_data;

-- 1) R5 の権限を戻す（適用前は anon・authenticated が 6 表すべてに TRUNCATE・REFERENCES・TRIGGER を持っていた）
GRANT TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_cases TO anon, authenticated;
GRANT TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_insights TO anon, authenticated;
GRANT TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_insight_sources TO anon, authenticated;
GRANT TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_requests TO anon, authenticated;
GRANT TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_shared_topics TO anon, authenticated;
GRANT TRUNCATE, REFERENCES, TRIGGER ON public.org_alignment_stage_reflection_candidates TO anon, authenticated;

-- 3) fn_is_company_admin を適用前の定義に戻す（作成者の条件を含む。本文は本番の pg_get_functiondef と同一）
CREATE OR REPLACE FUNCTION public.fn_is_company_admin(c_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 AS $function$
  select
    exists (
      select 1
      from company_members m
      where m.company_id = c_id
        and m.user_id    = auth.uid()
        and m.role       = 'admin'
    )
  or exists (
      select 1
      from companies co
      where co.id = c_id
        and co.created_by = auth.uid()
    );
$function$;

COMMIT;

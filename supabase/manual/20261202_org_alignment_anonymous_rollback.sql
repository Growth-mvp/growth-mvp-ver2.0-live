-- 組織変革ルームの匿名性：切り戻し（migration の取り消し）。本番には適用しない（承認後に別途）。
-- 前提：migration（20261202000000）を適用済み。backfill の前後のどちらでも使えるよう、保護領域の所有者を作成者列・依頼者列へ戻してから外す。
-- 注意：切り戻すと、匿名の投稿者が管理者の画面・DBから再び見えるようになる。切り戻しは、利用者への影響を確認してから判断する。

BEGIN;

-- 0. 作成者を守るトリガーと、backfill が追加した制約を先に外す（外さないと、戻した作成者を再び空にする・拒否する）
ALTER TABLE public.org_alignment_cases DROP CONSTRAINT IF EXISTS org_alignment_cases_anonymous_has_no_creator;
DROP TRIGGER IF EXISTS org_alignment_cases_anonymity_guard ON public.org_alignment_cases;
DROP TRIGGER IF EXISTS org_alignment_requests_requester_guard ON public.org_alignment_requests;
DROP FUNCTION IF EXISTS public.org_alignment_cases_anonymity_guard();
DROP FUNCTION IF EXISTS public.org_alignment_requests_requester_guard();

-- 1. 保護領域の所有者を作成者列へ戻す（匿名の行の作成者は空だったため、ここで戻す）
UPDATE public.org_alignment_cases c
   SET created_by = o.user_id
  FROM public.org_alignment_case_owners o
 WHERE o.case_id = c.id
   AND c.created_by IS NULL;

-- 2. 依頼者を依頼者列へ戻す
UPDATE public.org_alignment_requests r
   SET requested_by = q.user_id
  FROM public.org_alignment_request_requesters q
 WHERE q.request_id = r.id
   AND r.requested_by IS NULL;

-- 4. 元の行単位の権限へ戻す（現行スキーマの定義）
DROP POLICY IF EXISTS "admin_update_org_alignment_requests" ON public.org_alignment_requests;
CREATE POLICY "admin_update_org_alignment_requests" ON "public"."org_alignment_requests" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."company_members" "cm"
  WHERE (("cm"."company_id" = "org_alignment_requests"."company_id") AND ("cm"."user_id" = "auth"."uid"()) AND ("cm"."role" = 'admin'::"text"))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."company_members" "cm"
  WHERE (("cm"."company_id" = "org_alignment_requests"."company_id") AND ("cm"."user_id" = "auth"."uid"()) AND ("cm"."role" = 'admin'::"text")))));

DROP POLICY IF EXISTS "member_insert_org_alignment_requests" ON public.org_alignment_requests;
CREATE POLICY "member_insert_org_alignment_requests" ON "public"."org_alignment_requests" FOR INSERT WITH CHECK ((("requested_by" = "auth"."uid"()) AND (EXISTS ( SELECT 1
   FROM "public"."company_members" "cm"
  WHERE (("cm"."company_id" = "org_alignment_requests"."company_id") AND ("cm"."user_id" = "auth"."uid"())))) AND (EXISTS ( SELECT 1
   FROM "public"."org_alignment_cases" "c"
  WHERE (("c"."id" = "org_alignment_requests"."case_id") AND ("c"."company_id" = "org_alignment_requests"."company_id"))))));

DROP POLICY IF EXISTS "member_select_own_org_alignment_requests" ON public.org_alignment_requests;
CREATE POLICY "member_select_own_org_alignment_requests" ON "public"."org_alignment_requests" FOR SELECT USING ((("requested_by" = "auth"."uid"()) OR (EXISTS ( SELECT 1
   FROM "public"."company_members" "cm"
  WHERE (("cm"."company_id" = "org_alignment_requests"."company_id") AND ("cm"."user_id" = "auth"."uid"()) AND ("cm"."role" = 'admin'::"text"))))));

DROP POLICY IF EXISTS "org_alignment_cases_delete_company_scoped" ON public.org_alignment_cases;
CREATE POLICY "org_alignment_cases_delete_company_scoped" ON "public"."org_alignment_cases" FOR DELETE TO "authenticated" USING ((("created_by" = "auth"."uid"()) OR "public"."fn_is_company_admin"("company_id")));

DROP POLICY IF EXISTS "org_alignment_cases_insert_own_company" ON public.org_alignment_cases;
CREATE POLICY "org_alignment_cases_insert_own_company" ON "public"."org_alignment_cases" FOR INSERT TO "authenticated" WITH CHECK ((("created_by" = "auth"."uid"()) AND "public"."is_company_member"("company_id", ARRAY['admin'::"text", 'member'::"text"])));

DROP POLICY IF EXISTS "org_alignment_cases_select_company_scoped" ON public.org_alignment_cases;
CREATE POLICY "org_alignment_cases_select_company_scoped" ON "public"."org_alignment_cases" FOR SELECT TO "authenticated" USING ((("created_by" = "auth"."uid"()) OR "public"."fn_is_company_admin"("company_id")));

DROP POLICY IF EXISTS "org_alignment_cases_update_company_scoped" ON public.org_alignment_cases;
CREATE POLICY "org_alignment_cases_update_company_scoped" ON "public"."org_alignment_cases" FOR UPDATE TO "authenticated" USING ((("created_by" = "auth"."uid"()) OR "public"."fn_is_company_admin"("company_id"))) WITH CHECK ((("created_by" = "auth"."uid"()) OR "public"."fn_is_company_admin"("company_id")));


-- 4b. 削除の関数を外し、表の DELETE を移行前の権限へ戻す（本番の現状：anon と authenticated の両方に DELETE がある。2026-12-03 の読み取りで確認）
DROP FUNCTION IF EXISTS public.delete_org_alignment_case(uuid);
GRANT DELETE ON public.org_alignment_cases TO anon, authenticated;

-- 5. 保護領域を外す（1・2で値は作成者列・依頼者列へ戻してある）
DROP TABLE IF EXISTS public.org_alignment_request_requesters;
DROP TABLE IF EXISTS public.org_alignment_case_owners;

COMMIT;

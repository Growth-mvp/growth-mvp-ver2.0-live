-- 個別依頼の返答・追加確認・既読・担当・送信内容（20261204000000）の切り戻し。
-- 返答（org_alignment_request_messages）に行がある間は実行しない。行があると、この文は例外で止まり、何も変えない。
-- 返答データが入った後は、このSQLではなくアプリを前の版に戻す（手順は runbook の「第1段階の切り戻し」）。
-- 20261202 の匿名性修正（本番適用済み）は、この切り戻しの対象外。

DO $$
BEGIN
  IF to_regclass('public.org_alignment_request_messages') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.org_alignment_request_messages) THEN
    RAISE EXCEPTION 'org_alignment_request_messages has rows: back up and revert the app instead of running this rollback';
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.org_alignment_create_request(uuid, uuid, jsonb, text, text, text);
DROP FUNCTION IF EXISTS public.org_alignment_request_assign(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.org_alignment_request_mark_read(uuid, uuid);
DROP FUNCTION IF EXISTS public.org_alignment_request_post_message(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.org_alignment_request_reply(uuid, uuid, text, boolean);
DROP TABLE IF EXISTS public.org_alignment_request_messages;
ALTER TABLE public.org_alignment_requests DROP COLUMN IF EXISTS requester_read_at;
ALTER TABLE public.org_alignment_requests DROP COLUMN IF EXISTS submitted_summary;
ALTER TABLE public.org_alignment_requests DROP COLUMN IF EXISTS client_request_key;

-- 投稿の閲覧ポリシーを、20261202 の版（管理者は全投稿を読める）に戻す
DROP POLICY IF EXISTS org_alignment_cases_select_company_scoped ON public.org_alignment_cases;
CREATE POLICY org_alignment_cases_select_company_scoped ON public.org_alignment_cases
  FOR SELECT TO authenticated
  USING (
    created_by = auth.uid()
    OR fn_is_company_admin(company_id)
    OR EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = org_alignment_cases.id AND o.user_id = auth.uid())
  );
GRANT SELECT ON public.org_alignment_requests TO anon, authenticated;

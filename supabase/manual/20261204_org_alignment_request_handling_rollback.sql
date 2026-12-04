-- 個別依頼の返答・追加確認・既読・担当・送信内容（20261204000000）の切り戻し。
-- 送信済みの要約・送信キー・既読・返答があれば、データを保全するために中止する。
-- 利用開始後の対処は runbook の「第1段階の切り戻し」を参照。
-- 20261202 の匿名性修正（本番適用済み）は、この切り戻しの対象外。

BEGIN;

LOCK TABLE public.org_alignment_requests, public.org_alignment_request_messages
  IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.org_alignment_request_messages)
     OR EXISTS (
       SELECT 1 FROM public.org_alignment_requests
       WHERE submitted_summary IS NOT NULL
          OR client_request_key IS NOT NULL
          OR requester_read_at IS NOT NULL
     ) THEN
    RAISE EXCEPTION 'request handling has saved data: preserve the database and follow the runbook';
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

-- 本人だけが原文を読めるポリシーは、引き続き適用する。
GRANT SELECT ON public.org_alignment_requests TO anon, authenticated;

COMMIT;

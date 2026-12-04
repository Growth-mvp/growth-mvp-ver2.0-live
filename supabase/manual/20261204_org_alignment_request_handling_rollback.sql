-- 個別依頼の返答・追加確認・既読・担当（20261204000000）の切り戻し。
-- 既存の切り戻し（20261202_org_alignment_anonymous_rollback.sql）より先に実行する。返答の表が保護領域の表を参照するため。
-- 返答の内容（messages）は消える。依頼の状態・担当（handled_by）・管理者メモ（admin_note）は残す。

DROP FUNCTION IF EXISTS public.org_alignment_request_assign(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.org_alignment_request_mark_read(uuid, uuid);
DROP FUNCTION IF EXISTS public.org_alignment_request_post_message(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.org_alignment_request_reply(uuid, uuid, text, boolean);
DROP TABLE IF EXISTS public.org_alignment_request_messages;
ALTER TABLE public.org_alignment_requests DROP COLUMN IF EXISTS requester_read_at;

-- 氏名・所属部署の依頼単位保存（migration 20261205000000）の切り戻し。8引数関数と依頼者の列を取り除き、履歴を取り消す。
-- 前提：本番のアプリを、この機能を含まない版へ先に戻しておく（8引数関数を呼ぶ版を動かしたままにしない）。
-- 安全：氏名・所属部署の値が1件でも残っていれば中止する（列を消すとデータが失われるため）。値の退避方法を決めてから実施する。
-- 実行の前に：バックアップを取得し、適用後確認SQL（20261205_org_alignment_request_identity_postcheck.sql）を実行する。
-- 途中で失敗した場合：エラーを報告する。SQL Editor で結果が表示されなければ、取り消しとして ROLLBACK を実行する。
-- 実行は承認後のみ。

BEGIN;

DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205000000') THEN
    RAISE EXCEPTION 'abort: 20261205000000 の記録が無い（適用後の状態ではない）';
  END IF;
  IF EXISTS (SELECT 1 FROM public.org_alignment_requests WHERE requester_display_name IS NOT NULL OR requester_department IS NOT NULL) THEN
    RAISE EXCEPTION 'abort: 氏名・所属部署の値が残っている。列を消すとデータが失われるため中止（データは変更していない）';
  END IF;
END
$guard$;

DROP FUNCTION IF EXISTS public.org_alignment_create_request(uuid, uuid, jsonb, text, text, text, text, text);

ALTER TABLE public.org_alignment_requests
  DROP COLUMN IF EXISTS requester_display_name,
  DROP COLUMN IF EXISTS requester_department;

DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261205000000';

DO $post$
BEGIN
  IF to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'post: 8引数関数が残っている';
  END IF;
  IF to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'post: 旧6引数関数が無い（古いアプリの経路が壊れる）';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_requests' AND column_name IN ('requester_display_name', 'requester_department')) THEN
    RAISE EXCEPTION 'post: 依頼者の列が残っている';
  END IF;
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205000000') THEN
    RAISE EXCEPTION 'post: 履歴が残っている';
  END IF;
END
$post$;

COMMIT;

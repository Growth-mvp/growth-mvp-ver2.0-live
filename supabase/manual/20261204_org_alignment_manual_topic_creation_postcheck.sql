-- 全社論点の手動作成（migration 20261204000300）の適用後確認。変更は一切しない。
-- 実行：適用SQL（20261204_org_alignment_manual_topic_creation_apply.sql）の結果が成功した後に、同じ担当者が本番のSQL Editorで実行する。
-- 共有するのは結果の表（section・item・expected・actual・一致・note）だけ。接続文字列は書かない。
-- 「データ」の項目は、事前確認の結果（記録した件数）と一致することを手で照らし合わせる。

BEGIN READ ONLY;

SELECT v.section, v.item, v.expected, v.actual, CASE WHEN v.expected = '記録のみ' THEN NULL ELSE v.expected = v.actual END AS 一致, v.note
FROM (VALUES
  -- 移行履歴
  ('移行履歴', '20261204000300 の記録（1件のみ）', '記録あり（1件）',
     (SELECT CASE WHEN count(*) = 1 THEN '記録あり（1件）' ELSE '記録 ' || count(*)::text || ' 件' END FROM supabase_migrations.schema_migrations WHERE version = '20261204000300'), '2件以上なら再実行の疑い（報告する）'),
  ('移行履歴', '前提の記録（000000・000100・000200）が残っている', 'あり',
     CASE WHEN (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version IN ('20261204000000', '20261204000100', '20261204000200')) = 3 THEN 'あり' ELSE 'なし' END, ''),

  -- 関数の定義
  ('関数', 'save 関数に移行後の条件（publication_source_missing）がある', 'はい',
     CASE WHEN COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), '') LIKE '%publication_source_missing%'
          THEN 'はい' ELSE 'いいえ' END, ''),
  ('関数', 'create 関数に手動作成の分岐（p_request IS NULL で関連件数0）がある', 'はい',
     CASE WHEN COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)')), '') LIKE '%CASE WHEN p_request IS NULL THEN 0 ELSE 1 END%'
          THEN 'はい' ELSE 'いいえ' END, ''),
  ('関数', 'save 関数が SECURITY DEFINER', 'はい',
     CASE WHEN COALESCE((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), false) THEN 'はい' ELSE 'いいえ' END, ''),
  ('関数', 'create 関数が SECURITY DEFINER', 'はい',
     CASE WHEN COALESCE((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)')), false) THEN 'はい' ELSE 'いいえ' END, ''),

  -- 権限（移行の前と同じ）
  ('権限', 'anon：save 関数の実行', 'いいえ',
     CASE WHEN has_function_privilege('anon', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'authenticated：save 関数の実行', 'いいえ',
     CASE WHEN has_function_privilege('authenticated', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'service_role：save 関数の実行', 'はい',
     CASE WHEN has_function_privilege('service_role', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'anon：create 関数の実行', 'いいえ',
     CASE WHEN has_function_privilege('anon', 'public.org_alignment_create_topic_draft(uuid,uuid,uuid)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'authenticated：create 関数の実行', 'いいえ',
     CASE WHEN has_function_privilege('authenticated', 'public.org_alignment_create_topic_draft(uuid,uuid,uuid)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'service_role：create 関数の実行', 'はい',
     CASE WHEN has_function_privilege('service_role', 'public.org_alignment_create_topic_draft(uuid,uuid,uuid)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),

  -- データ（事前確認の記録と照らし合わせる。数値は変わらないこと）
  ('データ', '下書きの行数（事前確認の記録と同じ）', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_topic_drafts), ''),
  ('データ', '依頼が削除され request_id が NULL の下書き（事前確認の記録と同じ）', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_topic_drafts WHERE request_id IS NULL), ''),
  ('データ', '関連件数 0 の下書き（適用直後は 0 のはず）', '0',
     (SELECT count(*)::text FROM public.org_alignment_topic_drafts d JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id WHERE t.related_case_count = 0), '手動作成の画面が使われた後は増える（想定どおり）'),
  ('データ', '公開済みの全社論点の件数（事前確認の記録と同じ）', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_shared_topics WHERE publication_state = 'published'), '')
) AS v(section, item, expected, actual, note);

ROLLBACK;

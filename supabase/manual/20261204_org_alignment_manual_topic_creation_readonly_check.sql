-- 全社論点の手動作成（migration 20261204000300）の適用前確認。変更は一切しない。
-- 実行：認可された担当者が、本番のSQL Editorに貼って実行する。共有するのは結果の表（section・item・expected・actual・一致・note）だけ。
--       接続文字列は、このSQL・チャット・PR・ログに書かない。
-- 期待値は「20261204000100 と 20261204000200 が適用済み、20261204000300 が未適用」の状態。
-- 1つでも「一致」が「いいえ」の項目があれば、適用SQL（20261204_org_alignment_manual_topic_creation_apply.sql）を実行せずに報告する。

BEGIN READ ONLY;

SELECT v.section, v.item, v.expected, v.actual, CASE WHEN v.expected = '記録のみ' THEN NULL ELSE v.expected = v.actual END AS 一致, v.note
FROM (VALUES
  -- 移行履歴
  ('移行履歴', 'supabase_migrations.schema_migrations の存在', 'あり',
     CASE WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL THEN 'なし' ELSE 'あり' END, '無ければ適用SQLは止まる'),
  ('移行履歴', 'schema_migrations の name 列', 'あり',
     CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'supabase_migrations' AND table_name = 'schema_migrations' AND column_name = 'name') THEN 'あり' ELSE 'なし' END, ''),
  ('移行履歴', 'schema_migrations の statements 列は NULL を許す', 'はい',
     COALESCE((SELECT CASE WHEN is_nullable = 'YES' THEN 'はい' ELSE 'いいえ' END FROM information_schema.columns WHERE table_schema = 'supabase_migrations' AND table_name = 'schema_migrations' AND column_name = 'statements'), 'なし'),
     '「いいえ」なら、適用SQLの履歴の記録が失敗する可能性がある（実行前に報告する）'),
  ('移行履歴', '20261204000000（個別依頼）の記録', '記録あり',
     CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000000') THEN '記録あり' ELSE '記録なし' END, '前提'),
  ('移行履歴', '20261204000100（全社論点の公開）の記録', '記録あり',
     CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000100') THEN '記録あり' ELSE '記録なし' END, '前提：この migration の関数が前提'),
  ('移行履歴', '20261204000200（STAGE引き渡し）の記録', '記録あり',
     CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000200') THEN '記録あり' ELSE '記録なし' END, '前提'),
  ('移行履歴', '20261204000300（全社論点の手動作成）の記録', '記録なし',
     CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261204000300') THEN '記録あり' ELSE '記録なし' END, '「記録あり」なら適用済み。再実行しない'),

  -- 表と列
  ('表・列', 'companies', 'あり', CASE WHEN to_regclass('public.companies') IS NOT NULL THEN 'あり' ELSE 'なし' END, ''),
  ('表・列', 'company_members の role 列', 'あり',
     CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'company_members' AND column_name = 'role') THEN 'あり' ELSE 'なし' END, ''),
  ('表・列', 'org_alignment_requests', 'あり', CASE WHEN to_regclass('public.org_alignment_requests') IS NOT NULL THEN 'あり' ELSE 'なし' END, ''),
  ('表・列', 'org_alignment_shared_topics の related_case_count 列', 'あり',
     CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_shared_topics' AND column_name = 'related_case_count') THEN 'あり' ELSE 'なし' END, '公開条件の区別に使う'),
  ('表・列', 'org_alignment_topic_drafts（request_id・revision 列）', 'あり',
     CASE WHEN to_regclass('public.org_alignment_topic_drafts') IS NOT NULL
            AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_topic_drafts' AND column_name = 'request_id')
            AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_topic_drafts' AND column_name = 'revision')
          THEN 'あり' ELSE 'なし' END, '20261204000100 で作成'),

  -- 関数（移行の前の定義であること）
  ('関数', 'org_alignment_create_topic_draft(uuid,uuid,uuid) の存在', 'あり',
     CASE WHEN to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)') IS NOT NULL THEN 'あり' ELSE 'なし' END, ''),
  ('関数', 'create 関数が移行前の定義（手動作成の分岐を含まない）', 'はい',
     CASE WHEN COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)')), '') LIKE '%completed_request_not_found%'
            AND COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)')), '') NOT LIKE '%IF p_request IS NULL%'
          THEN 'はい' ELSE 'いいえ' END, '「いいえ」なら想定外の定義。適用しない'),
  ('関数', 'org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb) の存在', 'あり',
     CASE WHEN to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)') IS NOT NULL THEN 'あり' ELSE 'なし' END, ''),
  ('関数', 'save 関数が移行前の定義（依頼がない下書きの公開を拒否する条件を含む）', 'はい',
     CASE WHEN COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), '') LIKE '%AND (p_action <> ''publish'' OR request_id IS NOT NULL)%'
          THEN 'はい' ELSE 'いいえ' END, '「いいえ」なら想定外の定義。適用しない'),
  ('関数', 'save 関数に移行後の条件（publication_source_missing）が無い', 'いいえ',
     CASE WHEN COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), '') LIKE '%publication_source_missing%'
          THEN 'はい' ELSE 'いいえ' END, '「はい」なら適用済みの可能性。履歴も確認する'),
  ('関数', 'save 関数が SECURITY DEFINER', 'はい',
     CASE WHEN COALESCE((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)')), false) THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'anon：save 関数の実行', 'いいえ',
     CASE WHEN to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)') IS NULL THEN 'なし（関数が無い）'
          WHEN has_function_privilege('anon', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'authenticated：save 関数の実行', 'いいえ',
     CASE WHEN to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)') IS NULL THEN 'なし（関数が無い）'
          WHEN has_function_privilege('authenticated', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'service_role：save 関数の実行', 'はい',
     CASE WHEN to_regprocedure('public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)') IS NULL THEN 'なし（関数が無い）'
          WHEN has_function_privilege('service_role', 'public.org_alignment_save_topic_draft(uuid,uuid,uuid,integer,text,jsonb)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'anon：create 関数の実行', 'いいえ',
     CASE WHEN to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)') IS NULL THEN 'なし（関数が無い）'
          WHEN has_function_privilege('anon', 'public.org_alignment_create_topic_draft(uuid,uuid,uuid)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'authenticated：create 関数の実行', 'いいえ',
     CASE WHEN to_regprocedure('public.org_alignment_create_topic_draft(uuid,uuid,uuid)') IS NULL THEN 'なし（関数が無い）'
          WHEN has_function_privilege('authenticated', 'public.org_alignment_create_topic_draft(uuid,uuid,uuid)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),

  -- データ（想定外の状態の検出）
  ('データ', '下書きの行数', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_topic_drafts), ''),
  ('データ', '依頼由来の下書きで、依頼が残っているもの', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_topic_drafts WHERE request_id IS NOT NULL), ''),
  ('データ', '依頼が削除され request_id が NULL の下書き', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_topic_drafts WHERE request_id IS NULL), '適用後は公開できなくなる（意図した変更）。件数を記録する'),
  ('データ', '関連件数 0 の下書き（手動作成）', '0',
     (SELECT count(*)::text FROM public.org_alignment_topic_drafts d JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id WHERE t.related_case_count = 0), '0 以外なら想定外（適用しない）'),
  ('データ', '依頼由来の下書きで関連件数が 1 未満', '0',
     (SELECT count(*)::text FROM public.org_alignment_topic_drafts d JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id WHERE d.request_id IS NOT NULL AND t.related_case_count < 1), '0 以外なら想定外（適用しない）'),
  ('データ', '公開済みの全社論点の件数', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_shared_topics WHERE publication_state = 'published'), '適用後も変わらないことを確認する')
) AS v(section, item, expected, actual, note);

ROLLBACK;

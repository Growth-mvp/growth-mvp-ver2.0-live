-- 氏名・所属部署の依頼単位保存（migration 20261205000000）の適用後確認。変更は一切しない。
-- 実行：適用SQLの実行後に、認可された担当者が本番のSQL Editorに貼って実行する。共有するのは結果の表だけ。
-- 「件数（適用前の記録と同じ）」の行は、読み取り確認SQLの結果と照らし合わせる。

BEGIN READ ONLY;

SELECT v.section, v.item, v.expected, v.actual, CASE WHEN v.expected = '記録のみ' THEN NULL ELSE v.expected = v.actual END AS 一致, v.note
FROM (VALUES
  -- 移行履歴
  ('移行履歴', '20261205000000 の記録が1件', '1',
     (SELECT count(*)::text FROM supabase_migrations.schema_migrations WHERE version = '20261205000000'), ''),
  ('移行履歴', '前提の記録（20261204000000〜000300）の件数', '4',
     (SELECT count(*)::text FROM supabase_migrations.schema_migrations WHERE version IN ('20261204000000', '20261204000100', '20261204000200', '20261204000300')), ''),

  -- 表と列
  ('表・列', 'requester_display_name 列', 'あり',
     CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_requests' AND column_name = 'requester_display_name') THEN 'あり' ELSE 'なし' END, ''),
  ('表・列', 'requester_department 列', 'あり',
     CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_requests' AND column_name = 'requester_department') THEN 'あり' ELSE 'なし' END, ''),
  ('表・列', 'requester_display_name の CHECK（空白だけを拒否）', 'あり',
     CASE WHEN EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.org_alignment_requests'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%btrim(requester_display_name)%') THEN 'あり' ELSE 'なし' END, ''),

  -- 関数
  ('関数', '8引数の org_alignment_create_request の存在', 'あり',
     CASE WHEN to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)') IS NOT NULL THEN 'あり' ELSE 'なし' END, ''),
  ('関数', '8引数の定義に氏名必須の検査がある', 'はい',
     CASE WHEN COALESCE(pg_get_functiondef(to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)')), '') LIKE '%requester_name_required%' THEN 'はい' ELSE 'いいえ' END, ''),
  ('関数', '8引数の関数が SECURITY DEFINER', 'はい',
     CASE WHEN COALESCE((SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)')), false) THEN 'はい' ELSE 'いいえ' END, ''),
  ('関数', '6引数（旧）の org_alignment_create_request が残っている', 'あり',
     CASE WHEN to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text)') IS NOT NULL THEN 'あり' ELSE 'なし' END, '古い版のアプリがこの関数を呼ぶ'),

  -- 権限
  ('権限', 'anon：8引数関数の実行', 'いいえ',
     CASE WHEN has_function_privilege('anon', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'authenticated：8引数関数の実行', 'いいえ',
     CASE WHEN has_function_privilege('authenticated', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'service_role：8引数関数の実行', 'はい',
     CASE WHEN has_function_privilege('service_role', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'authenticated：requester_display_name の SELECT', 'いいえ',
     CASE WHEN has_column_privilege('authenticated', 'public.org_alignment_requests', 'requester_display_name', 'SELECT') THEN 'はい' ELSE 'いいえ' END, '利用者の画面に氏名を出さない'),
  ('権限', 'authenticated：requester_department の SELECT', 'いいえ',
     CASE WHEN has_column_privilege('authenticated', 'public.org_alignment_requests', 'requester_department', 'SELECT') THEN 'はい' ELSE 'いいえ' END, ''),

  -- データ（想定外の状態の検出）
  ('データ', '匿名依頼で氏名または所属部署が入っている行', '0',
     (SELECT count(*)::text FROM public.org_alignment_requests r JOIN public.org_alignment_cases c ON c.id = r.case_id
      WHERE c.visibility_mode = 'anonymous' AND (r.requester_display_name IS NOT NULL OR r.requester_department IS NOT NULL)), '1件でもあれば報告する'),
  ('データ', '名前付き依頼で氏名が空または空白の行', '0',
     (SELECT count(*)::text FROM public.org_alignment_requests r JOIN public.org_alignment_cases c ON c.id = r.case_id
      WHERE c.visibility_mode = 'named' AND r.requester_display_name IS NOT NULL AND btrim(r.requester_display_name) = ''), ''),
  ('データ', '依頼の件数（読み取り確認の記録と同じ）', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_requests), '適用で件数は変わらない'),
  ('データ', '名前付き依頼で氏名列が NULL のまま（適用前の依頼）', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_requests r JOIN public.org_alignment_cases c ON c.id = r.case_id
      WHERE c.visibility_mode = 'named' AND r.requester_display_name IS NULL), '管理者の画面ではアカウントの氏名を表示する（古い依頼）')
) AS v(section, item, expected, actual, note);

ROLLBACK;

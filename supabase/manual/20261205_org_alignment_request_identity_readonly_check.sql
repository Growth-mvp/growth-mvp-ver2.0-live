-- 氏名・所属部署の依頼単位保存（migration 20261205000000）の適用前確認。変更は一切しない。
-- 実行：認可された担当者が、本番のSQL Editorに貼って実行する。共有するのは結果の表（section・item・expected・actual・一致・note）だけ。
--       接続文字列は、このSQL・チャット・PR・ログに書かない。
-- 期待値は「20261204000000〜000300 が適用済み、20261205000000 が未適用」の状態。
-- 1つでも「一致」が「いいえ」の項目があれば、適用SQL（20261205_org_alignment_request_identity_apply.sql）を実行せずに報告する。

BEGIN READ ONLY;

SELECT v.section, v.item, v.expected, v.actual, CASE WHEN v.expected = '記録のみ' THEN NULL ELSE v.expected = v.actual END AS 一致, v.note
FROM (VALUES
  -- 移行履歴
  ('移行履歴', 'supabase_migrations.schema_migrations の存在', 'あり',
     CASE WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL THEN 'なし' ELSE 'あり' END, '無ければ適用SQLは止まる'),
  ('移行履歴', '前提の記録（20261204000000・000100・000200・000300）の件数', '4',
     (SELECT count(*)::text FROM supabase_migrations.schema_migrations WHERE version IN ('20261204000000', '20261204000100', '20261204000200', '20261204000300')), '4件揃っていること'),
  ('移行履歴', '20261205000000（本件）の記録', '記録なし',
     CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205000000') THEN '記録あり' ELSE '記録なし' END, '「記録あり」なら適用済みの可能性。再実行しない'),

  -- 表と列
  ('表・列', 'org_alignment_requests', 'あり',
     CASE WHEN to_regclass('public.org_alignment_requests') IS NOT NULL THEN 'あり' ELSE 'なし' END, ''),
  ('表・列', 'requester_display_name 列', 'なし',
     CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_requests' AND column_name = 'requester_display_name') THEN 'あり' ELSE 'なし' END, '「あり」なら適用済みの可能性'),
  ('表・列', 'requester_department 列', 'なし',
     CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'org_alignment_requests' AND column_name = 'requester_department') THEN 'あり' ELSE 'なし' END, '「あり」なら適用済みの可能性'),

  -- 関数
  ('関数', 'org_alignment_create_request（6引数・旧）の存在', 'あり',
     CASE WHEN to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text)') IS NOT NULL THEN 'あり' ELSE 'なし' END, '古い版のアプリがこの関数を呼ぶため、残ること'),
  ('関数', 'org_alignment_create_request（8引数・新）の存在', 'なし',
     CASE WHEN to_regprocedure('public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)') IS NOT NULL THEN 'あり' ELSE 'なし' END, '「あり」なら適用済みの可能性'),

  -- 権限（移行の前と同じ：利用者は依頼の表を表全体で読めない）
  ('権限', 'authenticated：org_alignment_requests の表全体の SELECT', 'いいえ',
     CASE WHEN has_table_privilege('authenticated', 'public.org_alignment_requests', 'SELECT') THEN 'はい' ELSE 'いいえ' END, '列単位の許可のみのはず'),
  ('権限', 'anon：org_alignment_requests の SELECT', 'いいえ',
     CASE WHEN has_table_privilege('anon', 'public.org_alignment_requests', 'SELECT') THEN 'はい' ELSE 'いいえ' END, ''),

  -- データ（件数の記録。適用後の比較に使う）
  ('データ', '依頼の件数', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_requests), ''),
  ('データ', '名前付き依頼の件数（case の visibility_mode = named）', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_requests r JOIN public.org_alignment_cases c ON c.id = r.case_id WHERE c.visibility_mode = 'named'), '適用前に作られた名前付き依頼は、氏名列が NULL のまま残る'),
  ('データ', '匿名依頼の件数（case の visibility_mode = anonymous）', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_requests r JOIN public.org_alignment_cases c ON c.id = r.case_id WHERE c.visibility_mode = 'anonymous'), '')
) AS v(section, item, expected, actual, note);

ROLLBACK;

-- 組織変革ルームの匿名性：担当者用の参照専用の確認SQL（変更は一切しない）
-- 実行：認可された担当者が、既存の管理接続（本番のSQL Editor）に貼って実行する。共有するのは結果の表（section・項目・期待・実際・一致・note）だけ。
--       接続文字列は、このSQL・チャット・PR・ログに書かない。
-- 移行の前でも後でも実行できる。存在しない表・関数は、その表・関数が存在するときだけ参照する（CASE の中で評価される文字列の問い合わせ）。
-- 期待値は「migration と backfill の適用後」の計画。移行の前に実行すると、「なし」「0」「表なし」の項目は想定どおり不一致になる（note 欄を参照）。
-- 含まないもの：スキーマを含む本番DBの復元可能時点（Supabase の定期バックアップ 2026-12-03 02:33:50 JST、PITR 未契約。手順書の節を参照）。

BEGIN READ ONLY;

SELECT v.section, v.item, v.expected, v.actual, CASE WHEN v.expected = '記録のみ' THEN NULL ELSE v.expected = v.actual END AS 一致, v.note
FROM (VALUES
  -- 移行履歴（supabase_migrations が無い環境では「該当なし」）
  ('移行履歴', 'migration 20261202000000 の適用（supabase_migrations の記録）', '適用済み',
     CASE WHEN to_regclass('supabase_migrations.schema_migrations') IS NULL THEN '該当なし（移行履歴の表が無い）'
          ELSE COALESCE((xpath('/row/v/text()', query_to_xml($q$SELECT CASE WHEN EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261202000000') THEN '適用済み' ELSE '未適用' END AS v$q$, false, true, '')))[1]::text, '該当なし') END,
     '20261202000000 の記録があれば適用済み（移行の後に手動で記録する）'),

  -- 表と行単位の権限
  ('表', 'org_alignment_case_owners（保護領域・所有者）', 'あり',
     CASE WHEN to_regclass('public.org_alignment_case_owners') IS NOT NULL THEN 'あり' ELSE 'なし' END, '移行で作成'),
  ('表', 'org_alignment_request_requesters（保護領域・依頼者）', 'あり',
     CASE WHEN to_regclass('public.org_alignment_request_requesters') IS NOT NULL THEN 'あり' ELSE 'なし' END, '移行で作成'),
  ('表', 'org_alignment_cases：行単位セキュリティ', 'はい',
     CASE WHEN COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.org_alignment_cases')), false) THEN 'はい' ELSE 'いいえ' END, ''),
  ('表', 'org_alignment_request_requesters：行単位セキュリティ', 'はい',
     CASE WHEN to_regclass('public.org_alignment_request_requesters') IS NULL THEN 'なし（表が無い）'
          WHEN COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.org_alignment_request_requesters')), false) THEN 'はい' ELSE 'いいえ' END, ''),
  ('表', 'org_alignment_case_owners：行単位セキュリティ', 'はい',
     CASE WHEN to_regclass('public.org_alignment_case_owners') IS NULL THEN 'なし（表が無い）'
          WHEN COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.org_alignment_case_owners')), false) THEN 'はい' ELSE 'いいえ' END, ''),

  -- 関数
  ('関数', 'delete_org_alignment_case(uuid)', 'あり（SECURITY DEFINER）',
     COALESCE((SELECT CASE WHEN p.prosecdef THEN 'あり（SECURITY DEFINER）' ELSE 'あり（SECURITY INVOKER）' END
               FROM pg_proc p WHERE p.oid = to_regprocedure('public.delete_org_alignment_case(uuid)')), 'なし'), '旧アプリの削除を止める関数（新アプリが使う）'),
  ('関数', 'org_alignment_cases_anonymity_guard()', 'あり',
     CASE WHEN to_regprocedure('public.org_alignment_cases_anonymity_guard()') IS NOT NULL THEN 'あり' ELSE 'なし' END, ''),
  ('関数', 'org_alignment_requests_requester_guard()', 'あり',
     CASE WHEN to_regprocedure('public.org_alignment_requests_requester_guard()') IS NOT NULL THEN 'あり' ELSE 'なし' END, ''),
  ('関数', 'fn_is_company_admin(uuid)（既存・参照）', 'あり',
     CASE WHEN to_regprocedure('public.fn_is_company_admin(uuid)') IS NOT NULL THEN 'あり' ELSE 'なし' END, ''),

  -- トリガーと制約
  ('トリガー', 'org_alignment_cases_anonymity_guard（有効）', 'あり',
     CASE WHEN EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname = 'org_alignment_cases_anonymity_guard' AND NOT t.tgisinternal AND t.tgenabled <> 'D') THEN 'あり' ELSE 'なし' END, ''),
  ('トリガー', 'org_alignment_requests_requester_guard（有効）', 'あり',
     CASE WHEN EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgname = 'org_alignment_requests_requester_guard' AND NOT t.tgisinternal AND t.tgenabled <> 'D') THEN 'あり' ELSE 'なし' END, ''),
  ('制約', 'org_alignment_cases_anonymous_has_no_creator', 'あり',
     CASE WHEN EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conname = 'org_alignment_cases_anonymous_has_no_creator') THEN 'あり' ELSE 'なし' END, 'backfill の後だけ「あり」。移行の直後は「なし」が正しい'),

  -- ポリシー（移行の定義の名前）
  ('ポリシー', 'org_alignment_case_owners_select_own', 'あり', CASE WHEN EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'org_alignment_case_owners_select_own') THEN 'あり' ELSE 'なし' END, ''),
  ('ポリシー', 'org_alignment_request_requesters_select_own', 'あり', CASE WHEN EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'org_alignment_request_requesters_select_own') THEN 'あり' ELSE 'なし' END, ''),
  ('ポリシー', 'org_alignment_cases_select_company_scoped', 'あり', CASE WHEN EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'org_alignment_cases_select_company_scoped') THEN 'あり' ELSE 'なし' END, ''),
  ('ポリシー', 'org_alignment_cases_insert_own_company', 'あり', CASE WHEN EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'org_alignment_cases_insert_own_company') THEN 'あり' ELSE 'なし' END, ''),
  ('ポリシー', 'org_alignment_cases_update_company_scoped', 'あり', CASE WHEN EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'org_alignment_cases_update_company_scoped') THEN 'あり' ELSE 'なし' END, ''),
  ('ポリシー', 'org_alignment_cases_delete_company_scoped', 'あり', CASE WHEN EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'org_alignment_cases_delete_company_scoped') THEN 'あり' ELSE 'なし' END, 'DELETE の権限は表から外れる（下の権限を参照）'),
  ('ポリシー', 'member_insert_org_alignment_requests', 'あり', CASE WHEN EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'member_insert_org_alignment_requests') THEN 'あり' ELSE 'なし' END, ''),
  ('ポリシー', 'member_select_own_org_alignment_requests', 'あり', CASE WHEN EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'member_select_own_org_alignment_requests') THEN 'あり' ELSE 'なし' END, ''),

  -- 権限（PostgREST の役割）。存在しない関数・表への権限確認は、存在するときだけ行う
  ('権限', 'authenticated：org_alignment_cases の DELETE', 'いいえ',
     CASE WHEN has_table_privilege('authenticated', 'public.org_alignment_cases', 'DELETE') THEN 'はい' ELSE 'いいえ' END, '旧アプリの削除は権限エラーで失敗する'),
  ('権限', 'anon：org_alignment_cases の DELETE', 'いいえ',
     CASE WHEN has_table_privilege('anon', 'public.org_alignment_cases', 'DELETE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'authenticated：delete_org_alignment_case の実行', 'はい',
     CASE WHEN to_regprocedure('public.delete_org_alignment_case(uuid)') IS NULL THEN 'なし（関数が無い）'
          WHEN has_function_privilege('authenticated', 'public.delete_org_alignment_case(uuid)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'anon：delete_org_alignment_case の実行', 'いいえ',
     CASE WHEN to_regprocedure('public.delete_org_alignment_case(uuid)') IS NULL THEN 'なし（関数が無い）'
          WHEN has_function_privilege('anon', 'public.delete_org_alignment_case(uuid)', 'EXECUTE') THEN 'はい' ELSE 'いいえ' END, ''),
  ('権限', 'authenticated：保護領域（所有者）への書き込み', 'いいえ',
     CASE WHEN to_regclass('public.org_alignment_case_owners') IS NULL THEN 'なし（表が無い）'
          WHEN has_table_privilege('authenticated', 'public.org_alignment_case_owners', 'INSERT')
            OR has_table_privilege('authenticated', 'public.org_alignment_case_owners', 'UPDATE')
            OR has_table_privilege('authenticated', 'public.org_alignment_case_owners', 'DELETE')
          THEN 'はい' ELSE 'いいえ' END, ''),

  -- データの状態（期待は移行とbackfillの後の値）
  ('データ', '匿名の投稿の件数', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_cases WHERE visibility_mode = 'anonymous'), ''),
  ('データ', '匿名の投稿で作成者列が残っている件数（backfill後は0）', '0',
     (SELECT count(*)::text FROM public.org_alignment_cases WHERE visibility_mode = 'anonymous' AND created_by IS NOT NULL), 'backfill の前は残っていてよい'),
  ('データ', '投稿のうち保護領域に所有者が無い件数（0が正）', '0',
     CASE WHEN to_regclass('public.org_alignment_case_owners') IS NULL THEN '表なし'
          ELSE (xpath('/row/v/text()', query_to_xml($q$SELECT count(*)::text AS v FROM public.org_alignment_cases c WHERE NOT EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = c.id)$q$, false, true, '')))[1]::text END, ''),
  ('データ', '匿名の依頼で依頼者列が残っている件数（backfill後は0）', '0',
     (SELECT count(*)::text FROM public.org_alignment_requests r JOIN public.org_alignment_cases c ON c.id = r.case_id WHERE c.visibility_mode = 'anonymous' AND r.requested_by IS NOT NULL), 'backfill の前は残っていてよい'),
  ('データ', '依頼のうち依頼者の保護領域が無い件数（0が正）', '0',
     CASE WHEN to_regclass('public.org_alignment_request_requesters') IS NULL THEN '表なし'
          ELSE (xpath('/row/v/text()', query_to_xml($q$SELECT count(*)::text AS v FROM public.org_alignment_requests r WHERE r.requested_by IS NULL AND NOT EXISTS (SELECT 1 FROM public.org_alignment_request_requesters q WHERE q.request_id = r.id)$q$, false, true, '')))[1]::text END, ''),
  ('データ', 'org_alignment_cases の行数（バックアップの対象）', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_cases), '3表の行バックアップと照合する'),
  ('データ', 'org_alignment_requests の行数（バックアップの対象）', '記録のみ',
     (SELECT count(*)::text FROM public.org_alignment_requests), ''),
  ('データ', 'org_alignment_insight_sources の行数（バックアップの対象）', '記録のみ',
     CASE WHEN to_regclass('public.org_alignment_insight_sources') IS NULL THEN '表なし'
          ELSE (xpath('/row/v/text()', query_to_xml($q$SELECT count(*)::text AS v FROM public.org_alignment_insight_sources$q$, false, true, '')))[1]::text END, '')
) AS v(section, item, expected, actual, note);

ROLLBACK;

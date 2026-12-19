-- 2026-12-15 私的な下書きの migration（20261215000100・20261215000200）が本番に存在することの確認。読み取りのみ。
-- 再適用はしない。移行履歴に 20261215 が無いため、履歴ではなく実オブジェクトで確認する。
-- 期待値は各行の注記。

-- E1 列
SELECT 'E1 private_alignment_draft column (expect true)' AS check_name,
  EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
    AND table_name = 'org_alignment_cases' AND column_name = 'private_alignment_draft') AS value;

-- E2 visibility_mode と状態の制約（expect true, true）
SELECT 'E2 visibility_mode check includes private (expect true)' AS check_name,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'org_alignment_cases_visibility_mode_check'
    AND pg_get_constraintdef(oid) LIKE '%private%') AS value;
SELECT 'E2 private status check exists (expect true)' AS check_name,
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'org_alignment_cases_private_status_check') AS value;

-- E3 保護トリガー（expect O）
SELECT 'E3 guard trigger enabled (expect O)' AS check_name, tgenabled AS value
FROM pg_trigger WHERE tgname = 'org_alignment_cases_private_draft_guard' AND NOT tgisinternal;

-- E4 トリガー関数は API ロールから実行不可（expect false,false,false）
SELECT 'E4 guard function execute (expect false,false,false)' AS check_name,
  has_function_privilege('authenticated', 'public.org_alignment_cases_private_draft_guard()', 'EXECUTE') AS authenticated,
  has_function_privilege('anon', 'public.org_alignment_cases_private_draft_guard()', 'EXECUTE') AS anon,
  has_function_privilege('service_role', 'public.org_alignment_cases_private_draft_guard()', 'EXECUTE') AS service_role;

-- E5 保存 RPC は service_role のみ（expect true,false,false,false）
SELECT 'E5 save RPC execute (expect true,false,false,false)' AS check_name,
  has_function_privilege('service_role', 'public.org_alignment_save_private_draft(uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE') AS service_role,
  has_function_privilege('authenticated', 'public.org_alignment_save_private_draft(uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE') AS authenticated,
  has_function_privilege('anon', 'public.org_alignment_save_private_draft(uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE') AS anon,
  has_function_privilege('public', 'public.org_alignment_save_private_draft(uuid,uuid,uuid,jsonb,jsonb)', 'EXECUTE') AS public_role;

-- E6 依頼 RPC は service_role のみ（expect true,false,false）
SELECT 'E6 create_request execute (expect true,false,false)' AS check_name,
  has_function_privilege('service_role', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') AS service_role,
  has_function_privilege('authenticated', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') AS authenticated,
  has_function_privilege('anon', 'public.org_alignment_create_request(uuid,uuid,jsonb,text,text,text,text,text)', 'EXECUTE') AS anon;

-- E7 件数のみ（情報。相談後も下書きは本人の行に残る設計のため、0 でなくてもよい。管理者からの閲覧可否は RLS で確認する）
SELECT 'E7 drafts stored and consulted (count only, informational)' AS check_name,
  count(*) FILTER (WHERE private_alignment_draft IS NOT NULL) AS drafts,
  count(*) FILTER (WHERE private_alignment_draft IS NOT NULL AND visibility_mode <> 'private') AS drafts_on_consulted_cases
FROM public.org_alignment_cases;

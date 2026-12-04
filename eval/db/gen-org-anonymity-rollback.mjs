/* 切り戻し用の SQL を現行スキーマのポリシー定義から作る（supabase/manual に出力。本番には適用しない）。 */
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const schema = fs.readFileSync(path.join(ROOT, 'supabase/schema_remote_20260708.sql'), 'utf8');
const policies = [...schema.matchAll(/CREATE POLICY "([^"]+)" ON "public"\."(org_alignment_(?:cases|requests))"[\s\S]*?;\n/g)].map((m) => ({
  name: m[1],
  table: m[2],
  stmt: m[0],
}));
const dropAndRestore = policies
  .map((p) => `DROP POLICY IF EXISTS "${p.name}" ON public.${p.table};\n${p.stmt}`)
  .join('\n');

const sql = `-- 組織変革ルームの匿名性：切り戻し（migration の取り消し）。本番には適用しない（承認後に別途）。
-- 前提：migration（20261202000000）を適用済み。backfill の前後のどちらでも使えるよう、保護領域の所有者を作成者列・依頼者列へ戻してから外す。
-- 注意：切り戻すと、匿名の投稿者が管理者の画面・DBから再び見えるようになる。切り戻しは、利用者への影響を確認してから判断する。

BEGIN;

-- 0. 作成者を守るトリガーと、backfill が追加した制約を先に外す（外さないと、戻した作成者を再び空にする・拒否する）
ALTER TABLE public.org_alignment_cases DROP CONSTRAINT IF EXISTS org_alignment_cases_anonymous_has_no_creator;
DROP TRIGGER IF EXISTS org_alignment_cases_anonymity_guard ON public.org_alignment_cases;
DROP TRIGGER IF EXISTS org_alignment_requests_requester_guard ON public.org_alignment_requests;
DROP FUNCTION IF EXISTS public.org_alignment_cases_anonymity_guard();
DROP FUNCTION IF EXISTS public.org_alignment_requests_requester_guard();

-- 1. 保護領域の所有者を作成者列へ戻す（匿名の行の作成者は空だったため、ここで戻す）
UPDATE public.org_alignment_cases c
   SET created_by = o.user_id
  FROM public.org_alignment_case_owners o
 WHERE o.case_id = c.id
   AND c.created_by IS NULL;

-- 2. 依頼者を依頼者列へ戻す
UPDATE public.org_alignment_requests r
   SET requested_by = q.user_id
  FROM public.org_alignment_request_requesters q
 WHERE q.request_id = r.id
   AND r.requested_by IS NULL;

-- 4. 元の行単位の権限へ戻す（現行スキーマの定義）
${dropAndRestore}

-- 4b. 削除の関数を外し、表の DELETE を移行前の権限へ戻す（本番の現状：anon と authenticated の両方に DELETE がある。2026-12-03 の読み取りで確認）
DROP FUNCTION IF EXISTS public.delete_org_alignment_case(uuid);
GRANT DELETE ON public.org_alignment_cases TO anon, authenticated;

-- 5. 保護領域を外す（1・2で値は作成者列・依頼者列へ戻してある）
DROP TABLE IF EXISTS public.org_alignment_request_requesters;
DROP TABLE IF EXISTS public.org_alignment_case_owners;

COMMIT;
`;

const out = path.join(ROOT, 'supabase/manual/20261202_org_alignment_anonymous_rollback.sql');
fs.writeFileSync(out, sql);
console.log('written', out, 'policies=', policies.length);

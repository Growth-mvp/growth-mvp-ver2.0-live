-- 組織変革ルーム：既存の匿名投稿・匿名依頼の所有者情報を保護領域へ移す（フェーズ3）
-- 前提：20261202000000_org_alignment_anonymous_owner.sql が適用済みで、アプリ（新版）が反映済みであること。
-- 本ファイルは migrations に含めない。本番では承認を得てから手動で実行する。
-- 実行前に 0) の確認SQL、実行後に 2) の確認SQLで件数を確かめる。冪等（再実行しても欠損・二重登録は起きない）。

-- 0) 移行前の確認（読み取りのみ）。期待：匿名投稿 3・投稿者本人の匿名依頼 2
SELECT
  (SELECT count(*) FROM org_alignment_cases WHERE visibility_mode = 'anonymous') AS anonymous_cases,
  (SELECT count(*) FROM org_alignment_cases WHERE visibility_mode = 'anonymous' AND created_by IS NOT NULL) AS anonymous_cases_with_creator,
  (SELECT count(*) FROM org_alignment_requests r JOIN org_alignment_cases c ON c.id = r.case_id
    WHERE c.visibility_mode = 'anonymous' AND r.requested_by IS NOT NULL AND r.requested_by = c.created_by) AS anonymous_requests_by_author,
  (SELECT count(*) FROM org_alignment_case_owners) AS owners_before;

BEGIN;

-- 1) 全投稿の作成者を保護領域へ移す（既に移した行は ON CONFLICT で重複しない）
INSERT INTO org_alignment_case_owners (case_id, user_id)
SELECT id, created_by
FROM org_alignment_cases
WHERE created_by IS NOT NULL
ON CONFLICT (case_id) DO NOTHING;

-- 2) 匿名投稿の本人による依頼を保護領域へ移す（管理者の依頼は requested_by に残す）
INSERT INTO org_alignment_request_requesters (request_id, case_id, user_id)
SELECT r.id, r.case_id, r.requested_by
FROM org_alignment_requests r
JOIN org_alignment_cases c ON c.id = r.case_id
WHERE c.visibility_mode = 'anonymous'
  AND r.requested_by IS NOT NULL
  AND r.requested_by = c.created_by
ON CONFLICT (case_id, user_id) DO NOTHING;

UPDATE org_alignment_requests r
SET requested_by = NULL
FROM org_alignment_cases c
WHERE c.id = r.case_id
  AND c.visibility_mode = 'anonymous'
  AND r.requested_by IS NOT NULL
  AND r.requested_by = c.created_by
  AND EXISTS (SELECT 1 FROM org_alignment_request_requesters x WHERE x.request_id = r.id);

-- 3) 匿名投稿の作成者を空にする（保護領域に移したもの）
UPDATE org_alignment_cases
SET created_by = NULL
WHERE visibility_mode = 'anonymous' AND created_by IS NOT NULL
  AND EXISTS (SELECT 1 FROM org_alignment_case_owners o WHERE o.case_id = org_alignment_cases.id);

-- 4) 匿名投稿に作成者が残っていないことを、制約として固定する
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'org_alignment_cases_anonymous_has_no_creator') THEN
    ALTER TABLE org_alignment_cases
      ADD CONSTRAINT org_alignment_cases_anonymous_has_no_creator
      CHECK (visibility_mode <> 'anonymous' OR created_by IS NULL) NOT VALID;
  END IF;
END $$;
ALTER TABLE org_alignment_cases VALIDATE CONSTRAINT org_alignment_cases_anonymous_has_no_creator;

-- 5) 移行後の確認（ここでゼロ以外なら ROLLBACK する）
DO $$
DECLARE
  v_left integer;
BEGIN
  SELECT count(*) INTO v_left FROM org_alignment_cases c
  WHERE c.visibility_mode = 'anonymous'
    AND (c.created_by IS NOT NULL OR NOT EXISTS (SELECT 1 FROM org_alignment_case_owners o WHERE o.case_id = c.id));
  IF v_left <> 0 THEN
    RAISE EXCEPTION 'backfill incomplete: % anonymous cases are not protected', v_left;
  END IF;
  SELECT count(*) INTO v_left FROM org_alignment_requests r
  JOIN org_alignment_cases c ON c.id = r.case_id
  JOIN org_alignment_case_owners o ON o.case_id = c.id
  WHERE c.visibility_mode = 'anonymous' AND r.requested_by IS NOT NULL AND r.requested_by = o.user_id;
  IF v_left <> 0 THEN
    RAISE EXCEPTION 'backfill incomplete: % anonymous requests still carry the author', v_left;
  END IF;
END $$;

COMMIT;

-- 2) 移行後の確認SQL（表示のみ）。期待：匿名投稿 3・作成者列 0・依頼者の保護領域 2・依頼者列 0
SELECT
  (SELECT count(*) FROM org_alignment_cases WHERE visibility_mode = 'anonymous') AS anonymous_cases,
  (SELECT count(*) FROM org_alignment_cases WHERE visibility_mode = 'anonymous' AND created_by IS NOT NULL) AS anonymous_with_creator_must_be_0,
  (SELECT count(*) FROM org_alignment_requests r JOIN org_alignment_cases c ON c.id = r.case_id
    JOIN org_alignment_case_owners o ON o.case_id = c.id
    WHERE c.visibility_mode = 'anonymous' AND r.requested_by IS NOT NULL AND r.requested_by = o.user_id) AS anonymous_requests_with_author_must_be_0,
  (SELECT count(*) FROM org_alignment_request_requesters) AS requesters_after,
  (SELECT count(*) FROM org_alignment_case_owners) AS owners_after;

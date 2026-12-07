-- デモ企業 a848db22-68ac-4672-bdf0-e65e8c70fc0b の旧副表 story_answers2 の1行だけを削除する。
-- 対象は story_answers2 の当該企業の1行のみ。strategy_data（本体answers2・answers12・その他）、他企業、トリガー・ガードには触れない。
-- 経営者が Supabase SQL Editor で [P0] → [P1] → [P2] の順に実行する。[P1] は承認後にのみ実行する。

-- ============================================================
-- [P0] 削除前確認（読取り専用）
-- ============================================================
BEGIN TRANSACTION READ ONLY;
SELECT 'target_legacy_rows' AS check_name, count(*)::text AS value
FROM public.story_answers2
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'target_main_answers2_type', jsonb_typeof(answers2)
FROM public.strategy_data
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'target_main_answers2_length', CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2)::text END
FROM public.strategy_data
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'target_revision', revision::text
FROM public.strategy_data
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'target_answers12_hash', md5(coalesce(answers12::text, ''))
FROM public.strategy_data
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'target_other_fields_hash', md5((to_jsonb(sd) - 'answers2' - 'revision' - 'updated_at')::text)
FROM public.strategy_data sd
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'company_wide_ambiguous_before',
       (SELECT count(*) FROM public.strategy_data sd
         WHERE jsonb_typeof(sd.answers2) = 'array' AND jsonb_array_length(sd.answers2) = 0
           AND EXISTS (SELECT 1 FROM public.story_answers2 sa WHERE sa.company_id = sd.company_id
                         AND jsonb_typeof(sa.answers2) = 'array' AND jsonb_array_length(sa.answers2) > 0))::text;
ROLLBACK;

-- 停止条件: target_legacy_rows が 1 でない / target_main_answers2_type が array でない / target_main_answers2_length が 0 でない
-- company_wide_ambiguous_before は参考値（他企業に曖昧データがあれば、その件数は本作業では扱わず報告する）。

-- ============================================================
-- [P1] 削除（経営者の承認後にのみ実行。1回だけ実行）
-- ============================================================
BEGIN;
DO $delete_legacy$
DECLARE
  c_company constant uuid := 'a848db22-68ac-4672-bdf0-e65e8c70fc0b';
  v_legacy_rows integer;
  v_main_type text;
  v_main_length integer;
  v_deleted integer;
  v_before_answers12 text;
  v_before_other text;
  v_after_answers12 text;
  v_after_other text;
  v_revision_before integer;
  v_revision_after integer;
BEGIN
  SELECT count(*) INTO v_legacy_rows FROM public.story_answers2 WHERE company_id = c_company;
  IF v_legacy_rows <> 1 THEN RAISE EXCEPTION '対象の旧副表行数が 1 ではありません（%）', v_legacy_rows; END IF;

  SELECT jsonb_typeof(answers2), CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) END,
         md5(coalesce(answers12::text, '')), md5((to_jsonb(sd) - 'answers2' - 'revision' - 'updated_at')::text), revision
    INTO v_main_type, v_main_length, v_before_answers12, v_before_other, v_revision_before
  FROM public.strategy_data sd WHERE company_id = c_company;
  IF v_main_type IS DISTINCT FROM 'array' OR v_main_length <> 0 THEN
    RAISE EXCEPTION '本体 answers2 が空配列ではありません（type=%, length=%）', v_main_type, v_main_length;
  END IF;

  DELETE FROM public.story_answers2 WHERE company_id = c_company;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted <> 1 THEN RAISE EXCEPTION '削除件数が 1 ではありません（%）', v_deleted; END IF;

  SELECT md5(coalesce(answers12::text, '')), md5((to_jsonb(sd) - 'answers2' - 'revision' - 'updated_at')::text), revision
    INTO v_after_answers12, v_after_other, v_revision_after
  FROM public.strategy_data sd WHERE company_id = c_company;
  IF v_after_answers12 <> v_before_answers12 THEN RAISE EXCEPTION 'answers12 が変化しています'; END IF;
  IF v_after_other <> v_before_other THEN RAISE EXCEPTION '他の経営データが変化しています'; END IF;
  IF v_revision_after <> v_revision_before THEN RAISE EXCEPTION 'revision が変化しています'; END IF;
END;
$delete_legacy$;
COMMIT;

-- ============================================================
-- [P2] 削除後確認（読取り専用）
-- ============================================================
BEGIN TRANSACTION READ ONLY;
SELECT 'target_legacy_rows_after' AS check_name,
       (SELECT count(*) FROM public.story_answers2 WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b')::text AS value
UNION ALL
SELECT 'target_main_answers2_after',
       jsonb_typeof(answers2) || ':' || jsonb_array_length(answers2)::text
FROM public.strategy_data WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'target_revision_after', revision::text
FROM public.strategy_data WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'target_answers12_hash_after', md5(coalesce(answers12::text, ''))
FROM public.strategy_data WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'target_other_fields_hash_after', md5((to_jsonb(sd) - 'answers2' - 'revision' - 'updated_at')::text)
FROM public.strategy_data sd WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
UNION ALL
SELECT 'company_wide_ambiguous_empty_main_after',
       (SELECT count(*) FROM public.strategy_data sd
         WHERE jsonb_typeof(sd.answers2) = 'array' AND jsonb_array_length(sd.answers2) = 0
           AND EXISTS (SELECT 1 FROM public.story_answers2 sa WHERE sa.company_id = sd.company_id
                         AND jsonb_typeof(sa.answers2) = 'array' AND jsonb_array_length(sa.answers2) > 0))::text
UNION ALL
SELECT 'company_wide_null_main_legacy_after',
       (SELECT count(*) FROM public.strategy_data sd
         WHERE sd.answers2 IS NULL
           AND EXISTS (SELECT 1 FROM public.story_answers2 sa WHERE sa.company_id = sd.company_id
                         AND jsonb_typeof(sa.answers2) = 'array' AND jsonb_array_length(sa.answers2) > 0))::text
UNION ALL
SELECT 'company_wide_legacy_without_main_row_after',
       (SELECT count(*) FROM public.story_answers2 sa
         WHERE NOT EXISTS (SELECT 1 FROM public.strategy_data sd WHERE sd.company_id = sa.company_id))::text;
ROLLBACK;

-- 判定：target_legacy_rows_after = 0、target_main_answers2_after = array:0、revision と各ハッシュが [P0] と一致、
--       company_wide_ambiguous_empty_main_after = 0 かつ company_wide_null_main_legacy_after = 0 で完了。
-- company_wide_legacy_without_main_row_after は参考値（本体行のない旧副表の件数）。0 でない場合は別途報告する。

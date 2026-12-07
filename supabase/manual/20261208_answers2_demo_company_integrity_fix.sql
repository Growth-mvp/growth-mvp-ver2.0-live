-- 対象: デモ用企業 a848db22-68ac-4672-bdf0-e65e8c70fc0b（実顧客ではない）
-- 状態: strategy_data.answers2 = 空配列（本体0件）、story_answers2 = 1行（旧副表1件）
-- 方針: 旧副表は変更せず保持し、その内容を strategy_data.answers2 へ複写して正本を一致させる。
-- answers12 やその他の経営データは変更しない。回答本文は出力しない（件数・真偽値・ハッシュのみ）。
-- 実行順: [A] 適用前確認（読取り） → [B] 修正（1トランザクション） → [C] 適用後確認（読取り） → [D] 切り戻し（必要時のみ）
-- [B][D] は経営者の承認後にのみ実行する。

-- ============================================================
-- [A0] 旧回答の構造確認（読取り専用。回答本文・値は出力せず、キー名・型・有無・件数のみ）
-- ============================================================
BEGIN TRANSACTION READ ONLY;
SELECT e.ord,
       jsonb_typeof(e.el) AS element_type,
       CASE WHEN jsonb_typeof(e.el) = 'object' THEN
         (SELECT jsonb_object_agg(k.key, jsonb_typeof(e.el -> k.key) ORDER BY k.key)
            FROM jsonb_object_keys(e.el) AS k(key))
       END AS key_types,
       CASE WHEN jsonb_typeof(e.el) = 'object' AND e.el ? 'id' THEN jsonb_typeof(e.el -> 'id') END AS id_type,
       CASE WHEN jsonb_typeof(e.el) = 'object' AND e.el ? 'id'
            THEN (e.el ->> 'id') ~ '^ch[0-9]+-q[0-9]+$' END AS id_matches_template_pattern,
       CASE WHEN jsonb_typeof(e.el) = 'object' AND e.el ? 'answer' THEN char_length(e.el ->> 'answer') END AS answer_char_length,
       CASE WHEN jsonb_typeof(e.el) = 'object' AND e.el ? 'deepDive' THEN jsonb_typeof(e.el -> 'deepDive') END AS deep_dive_type
FROM public.story_answers2 sa
CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(sa.answers2) = 'array' THEN sa.answers2 ELSE '[]'::jsonb END
     ) WITH ORDINALITY AS e(el, ord)
WHERE sa.company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
ORDER BY e.ord;
ROLLBACK;

-- ============================================================
-- [A] 適用前確認（読取り専用）
-- ============================================================

-- A1: 対象企業の本体行（revision と配列状態）
BEGIN TRANSACTION READ ONLY;
SELECT count(*) AS strategy_rows,
       max(revision) AS revision,
       max(jsonb_typeof(answers2)) AS main_answers2_type,
       max(CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) END) AS main_answers2_length
FROM public.strategy_data
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b';
ROLLBACK;

-- A2: 旧副表（件数・配列長・形式の健全性。本文は出力しない）
BEGIN TRANSACTION READ ONLY;
SELECT count(*) AS legacy_rows,
       max(jsonb_typeof(answers2)) AS legacy_type,
       max(CASE WHEN jsonb_typeof(answers2) = 'array' THEN jsonb_array_length(answers2) END) AS legacy_length,
       count(*) FILTER (WHERE jsonb_typeof(answers2) = 'array'
                        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(answers2) e
                                        WHERE jsonb_typeof(e) <> 'object' OR nullif(e->>'id', '') IS NULL)) AS shape_ok_rows,
       max(updated_at) AS legacy_updated_at
FROM public.story_answers2
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b';
ROLLBACK;

-- A3: 意図的な削除の痕跡（全削除は story_answers2 を消してから strategy_data を初期化する）
BEGIN TRANSACTION READ ONLY;
SELECT action,
       count(*) AS events,
       max(created_at) AS last_event_at
FROM public.audit_logs
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b'
  AND action IN ('data:delete-all')
GROUP BY action;
ROLLBACK;

-- A4: 本体以外の経営データのハッシュ（修正前後で一致することを確認する基準値）
BEGIN TRANSACTION READ ONLY;
SELECT md5(coalesce(answers12::text, '')) AS answers12_hash,
       md5((to_jsonb(sd) - 'answers2' - 'revision' - 'updated_at')::text) AS other_fields_hash
FROM public.strategy_data sd
WHERE company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b';
ROLLBACK;

-- A5: 整合性ガードの存在（修正時の一時無効化が必要かどうか）
BEGIN TRANSACTION READ ONLY;
SELECT tgname, tgenabled
FROM pg_trigger
WHERE tgrelid = 'public.strategy_data'::regclass
  AND tgname = 'trg_guard_ambiguous_story_answers2_empty';
ROLLBACK;

-- 停止条件: A1 が 1行でない / main_answers2_length が 0 でない / A2 が 1行でない・legacy_length が 0 / shape_ok_rows が 0
--           / A3 に data:delete-all の記録があり legacy_updated_at より後 → 修正せず停止して報告する。

-- ============================================================
-- [B] 修正（経営者の承認後にのみ実行。Supabase SQL Editorで1回だけ実行）
-- ============================================================
-- 実行前に、A1 で得た revision を v_expected_revision に設定する（未設定の場合は何も変更せず停止する）。
-- ガードは本番に存在しないため無効化しない（A5 で存在が確認された場合は実行せず停止する）。
-- 本SQLは移行 20261207000000 の適用前に実行する。適用後にガードが存在すると、UPDATE が PT409 で拒否される。
BEGIN;
DO $fix$
DECLARE
  c_company constant uuid := 'a848db22-68ac-4672-bdf0-e65e8c70fc0b';
  v_expected_revision integer := NULL;  -- 例: 42（A1 の revision）
  v_row public.strategy_data%ROWTYPE;
  v_legacy jsonb;
  v_legacy_rows integer;
  v_before_answers12 text;
  v_before_other text;
  v_after_answers12 text;
  v_after_other text;
BEGIN
  IF v_expected_revision IS NULL THEN
    RAISE EXCEPTION 'v_expected_revision が未設定です。A1 の revision を設定してください';
  END IF;

  SELECT * INTO v_row FROM public.strategy_data WHERE company_id = c_company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '対象企業の strategy_data 行がありません'; END IF;
  IF v_row.revision <> v_expected_revision THEN RAISE EXCEPTION 'revision が確認時と異なります（確認: %, 現在: %）', v_expected_revision, v_row.revision; END IF;
  IF jsonb_typeof(v_row.answers2) IS DISTINCT FROM 'array' OR jsonb_array_length(v_row.answers2) <> 0 THEN
    RAISE EXCEPTION '本体 answers2 が空配列ではありません';
  END IF;

  SELECT count(*) INTO v_legacy_rows FROM public.story_answers2 WHERE company_id = c_company;
  IF v_legacy_rows <> 1 THEN RAISE EXCEPTION '旧副表の行数が 1 ではありません（%）', v_legacy_rows; END IF;

  SELECT answers2 INTO v_legacy FROM public.story_answers2 WHERE company_id = c_company;
  IF jsonb_typeof(v_legacy) IS DISTINCT FROM 'array' OR jsonb_array_length(v_legacy) <> 1 THEN
    RAISE EXCEPTION '旧副表の配列長が 1 ではありません';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_legacy) e
             WHERE jsonb_typeof(e) <> 'object' OR nullif(e->>'id', '') IS NULL) THEN
    RAISE EXCEPTION '旧副表の要素形式が Stage2Answer と互換ではありません';
  END IF;

  IF EXISTS (SELECT 1 FROM public.audit_logs
             WHERE company_id = c_company AND action = 'data:delete-all'
               AND created_at > (SELECT max(updated_at) FROM public.story_answers2 WHERE company_id = c_company)) THEN
    RAISE EXCEPTION '旧副表より後に全削除の記録があります。意図的削除の可能性があるため停止します';
  END IF;

  v_before_answers12 := md5(coalesce(v_row.answers12::text, ''));
  v_before_other := md5((to_jsonb(v_row) - 'answers2' - 'revision' - 'updated_at')::text);

  UPDATE public.strategy_data
     SET answers2 = v_legacy
   WHERE id = v_row.id AND company_id = c_company AND revision = v_expected_revision;

  SELECT * INTO v_row FROM public.strategy_data WHERE company_id = c_company;
  v_after_answers12 := md5(coalesce(v_row.answers12::text, ''));
  v_after_other := md5((to_jsonb(v_row) - 'answers2' - 'revision' - 'updated_at')::text);

  IF v_row.answers2 IS DISTINCT FROM v_legacy THEN RAISE EXCEPTION '複写後の本体が旧副表と一致しません'; END IF;
  IF v_row.revision <> v_expected_revision + 1 THEN RAISE EXCEPTION '複写後の revision が想定と異なります'; END IF;
  IF v_after_answers12 <> v_before_answers12 THEN RAISE EXCEPTION 'answers12 が変化しています'; END IF;
  IF v_after_other <> v_before_other THEN RAISE EXCEPTION '他の経営データが変化しています'; END IF;
END;
$fix$;
COMMIT;

-- ============================================================
-- [C] 適用後確認（読取り専用）
-- ============================================================

-- C1: 本体と旧副表の一致、revision、ガードの状態（回答本文は出力しない）
BEGIN TRANSACTION READ ONLY;
SELECT sd.revision,
       jsonb_typeof(sd.answers2) AS main_answers2_type,
       jsonb_array_length(sd.answers2) AS main_answers2_length,
       (sd.answers2 = sa.answers2) AS main_equals_legacy,
       (SELECT count(*) FROM public.story_answers2 WHERE company_id = sd.company_id) AS legacy_rows,
       md5(coalesce(sd.answers12::text, '')) AS answers12_hash,
       md5((to_jsonb(sd) - 'answers2' - 'revision' - 'updated_at')::text) AS other_fields_hash,
       (SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'public.strategy_data'::regclass
          AND tgname = 'trg_guard_ambiguous_story_answers2_empty') AS guard_enabled
FROM public.strategy_data sd
JOIN public.story_answers2 sa ON sa.company_id = sd.company_id
WHERE sd.company_id = 'a848db22-68ac-4672-bdf0-e65e8c70fc0b';
ROLLBACK;

-- C2: 会社全体の曖昧データ件数（0 になることを確認）
BEGIN TRANSACTION READ ONLY;
SELECT count(*) AS ambiguous_empty_main_companies
FROM public.strategy_data sd
WHERE jsonb_typeof(sd.answers2) = 'array' AND jsonb_array_length(sd.answers2) = 0
  AND EXISTS (SELECT 1 FROM public.story_answers2 sa
              WHERE sa.company_id = sd.company_id
                AND jsonb_typeof(sa.answers2) = 'array' AND jsonb_array_length(sa.answers2) > 0);
ROLLBACK;

-- ============================================================
-- [D] 切り戻し（経営者の承認後のみ。本体を空配列に戻す。旧副表は触らない）
-- ============================================================
-- 条件: 本体が旧副表と一致し、revision が [B] の後の値（v_expected_revision + 1）であること。
BEGIN;
DO $rollback$
DECLARE
  c_company constant uuid := 'a848db22-68ac-4672-bdf0-e65e8c70fc0b';
  v_post_revision integer := NULL;  -- 例: 43（C1 の revision）
  v_row public.strategy_data%ROWTYPE;
BEGIN
  IF v_post_revision IS NULL THEN RAISE EXCEPTION 'v_post_revision が未設定です'; END IF;
  SELECT * INTO v_row FROM public.strategy_data WHERE company_id = c_company FOR UPDATE;
  IF v_row.revision <> v_post_revision THEN RAISE EXCEPTION 'revision が変わっているため切り戻しを停止します'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.story_answers2 sa WHERE sa.company_id = c_company AND sa.answers2 = v_row.answers2) THEN
    RAISE EXCEPTION '本体が旧副表と一致しないため切り戻しを停止します';
  END IF;

  UPDATE public.strategy_data SET answers2 = '[]'::jsonb
   WHERE id = v_row.id AND company_id = c_company AND revision = v_post_revision;

  SELECT * INTO v_row FROM public.strategy_data WHERE company_id = c_company;
  IF jsonb_typeof(v_row.answers2) IS DISTINCT FROM 'array' OR jsonb_array_length(v_row.answers2) <> 0 THEN
    RAISE EXCEPTION '切り戻し後の本体が空配列ではありません';
  END IF;
END;
$rollback$;
COMMIT;

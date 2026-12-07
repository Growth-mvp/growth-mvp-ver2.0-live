-- GROWTH SHIFT PHASE1-C-1: okrs過剰ACL縮小の切り戻し
--
-- 本番実行は別途承認されるまで禁止。このファイルは実行しない。
-- 切り戻し前に、precheckで保存したrestore_grants_sqlを下記変数へ貼り付けること。
-- それ以外の権限を推測で追加しない。grantor identityは戻さず、privilegeとgrant optionを戻す。
--
-- 安全ゲート:
--   v_separate_approval はfalseのままでは停止する。承認後にtrueへ変更する。
--   v_precheck_capture_confirmed はprecheck結果を保全・照合した後のみtrueにする。
--   v_restore_grants_sqlにはprecheckが出力したGRANT文だけを貼る。何もなければ空文字のまま。
--   このブロックはGRANT文のallowlistを検査してから変更する。

BEGIN;
DO $rollback$
DECLARE
  v_separate_approval boolean := false; -- 別途承認後のみtrue
  v_precheck_capture_confirmed boolean := false; -- 保存済みprecheck結果と照合後のみtrue
  v_restore_grants_sql text := 'PASTE_PRECHECK_RESTORE_GRANTS_HERE';
  v_statement text;
  v_privilege text;
BEGIN
  IF NOT v_separate_approval THEN
    RAISE EXCEPTION '停止: 本番切り戻しの別途承認が必要です';
  END IF;
  IF NOT v_precheck_capture_confirmed THEN
    RAISE EXCEPTION '停止: 保存済みprecheck結果の確認が必要です';
  END IF;
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION '停止: このrunbookはpostgres roleでの適用を前提とします';
  END IF;
  IF to_regclass('public.okrs') IS NULL THEN
    RAISE EXCEPTION '停止: public.okrsがありません';
  END IF;
  IF v_restore_grants_sql = 'PASTE_PRECHECK_RESTORE_GRANTS_HERE' THEN
    RAISE EXCEPTION '停止: precheckが出力したrestore_grants_sqlを貼ってください';
  END IF;

  -- applyが直接ACLを変更した3 roleだけを初期化し、保存したGRANTだけを復元する。
  REVOKE ALL PRIVILEGES ON TABLE public.okrs FROM PUBLIC, anon, authenticated;
  FOREACH v_statement IN ARRAY regexp_split_to_array(v_restore_grants_sql, ';') LOOP
    v_statement := btrim(v_statement, E' \t\n\r');
    IF v_statement = '' THEN
      CONTINUE;
    END IF;
    IF v_statement !~* '^GRANT (SELECT|INSERT|UPDATE|DELETE|TRUNCATE|TRIGGER|REFERENCES|MAINTAIN) ON TABLE public[.]okrs TO (PUBLIC|anon|authenticated)$'
       AND v_statement !~* '^GRANT (SELECT|INSERT|UPDATE|DELETE|TRUNCATE|TRIGGER|REFERENCES|MAINTAIN) ON TABLE public[.]okrs TO (PUBLIC|anon|authenticated) WITH GRANT OPTION$'
       AND v_statement !~* $column_grant$^GRANT (SELECT|INSERT|UPDATE|REFERENCES) \(("([^\"]|"")*"|[a-z_][a-z_0-9$]*)\) ON TABLE public[.]okrs TO (PUBLIC|anon|authenticated)( WITH GRANT OPTION)?$$column_grant$ THEN
      RAISE EXCEPTION '停止: precheck生成文以外のGRANT文が含まれています: %', v_statement;
    END IF;
    EXECUTE v_statement;
  END LOOP;

  -- service_roleには触れていない。precheck/postcheckでサービス権限の不変を比較する。
END;
$rollback$;
COMMIT;

-- 切り戻し後、precheckのraw ACL / effective grants / RLS policy / triggerと比較する。
-- GRANT文を空のままでも適用するとpublic/anon/authenticatedの直接ACLを消すため、
-- 変数がplaceholderのままなら上のDOが例外停止し、変更はcommitされない。

-- GROWTH SHIFT PHASE1-C-1: okrsテーブル過剰ACLの緊急縮小
--
-- 本番実行は別途承認されるまで禁止。このファイルは実行しない。
-- 適用前に20261207_okrs_acl_emergency_precheck.sqlの全結果を保存すること。
-- 初期値のv_separate_approval=falseでは必ず停止する。別途承認が得られた場合だけ、
-- 実行担当者が値をtrueに変更してSQL Editorで実行する。
--
-- 対象はpublic.okrsのACLのみ。RLS、policy、行データ、trigger、functionは変更しない。
-- authenticatedのSELECT/INSERT/UPDATE/DELETE実効権限を維持し、service_roleは一切変更しない。
-- service_roleへの7権限が直接付与されていることを条件にし、PUBLIC撤去による波及を防ぐ。

BEGIN;
DO $apply$
DECLARE
  v_separate_approval boolean := false; -- 別途承認後のみtrueに変更
  v_privilege text;
  v_unwanted text[] := ARRAY['TRUNCATE', 'TRIGGER', 'REFERENCES'];
  v_service_privileges text[];
  v_service_role_oid oid;
  v_column record;
BEGIN
  IF NOT v_separate_approval THEN
    RAISE EXCEPTION '停止: 本番実行の別途承認が必要です';
  END IF;
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION '停止: このrunbookはpostgres roleでの適用を前提とします';
  END IF;
  IF to_regclass('public.okrs') IS NULL THEN
    RAISE EXCEPTION '停止: public.okrsがありません';
  END IF;
  IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.okrs'::regclass) <> 'postgres' THEN
    RAISE EXCEPTION '停止: ownerがprecheck想定のpostgresではありません';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.okrs'::regclass) THEN
    RAISE EXCEPTION '停止: okrs RLSが有効ではありません';
  END IF;
  IF to_regrole('anon') IS NULL OR to_regrole('authenticated') IS NULL OR to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION '停止: Supabase roleが不足しています';
  END IF;

  -- この処理は現状のauthenticated CRUDを維持するため、precheckで4権限が有効であることを要求。
  FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
    IF NOT has_table_privilege('authenticated', 'public.okrs', v_privilege) THEN
      RAISE EXCEPTION '停止: authenticatedの既存 % 権限が確認できません', v_privilege;
    END IF;
  END LOOP;

  -- service_roleの実効権限名を、現在のACLからPostgreSQLの対応範囲に合わせて列挙する。
  -- PGの版により権限種別が異なる場合にも、ACLに現れる権限を一律に比較する。
  v_service_role_oid := to_regrole('service_role')::oid;
  SELECT COALESCE(array_agg(DISTINCT acl.privilege_type), ARRAY[]::text[])
  INTO v_service_privileges
  FROM pg_class c
  CROSS JOIN LATERAL aclexplode(c.relacl) acl
  WHERE c.oid = 'public.okrs'::regclass AND c.relacl IS NOT NULL
    AND has_table_privilege('service_role', c.oid, acl.privilege_type);

  -- PUBLIC/anon ACLの撤去でservice_roleの実効権限が落ちないよう、
  -- その権限をservice_role自身への直接ACLが既に保証していることを必須にする。
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) source_acl
    WHERE c.oid = 'public.okrs'::regclass
      AND c.relacl IS NOT NULL
      AND (source_acl.grantee = 0 OR source_acl.grantee = to_regrole('anon')::oid)
      AND has_table_privilege('service_role', c.oid, source_acl.privilege_type)
      AND NOT EXISTS (
        SELECT 1
        FROM aclexplode(c.relacl) service_acl
        WHERE service_acl.grantee = v_service_role_oid
          AND service_acl.privilege_type = source_acl.privilege_type
      )
  ) THEN
    RAISE EXCEPTION '停止: PUBLIC/anon ACL撤去がservice_role権限を減らす可能性があります';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN LATERAL aclexplode(a.attacl) source_acl
    WHERE c.oid = 'public.okrs'::regclass
      AND a.attacl IS NOT NULL
      AND (source_acl.grantee = 0 OR source_acl.grantee = to_regrole('anon')::oid)
      AND has_column_privilege('service_role', c.oid, a.attname, source_acl.privilege_type)
      AND NOT has_table_privilege('service_role', c.oid, source_acl.privilege_type)
      AND NOT EXISTS (
        SELECT 1
        FROM pg_attribute service_column
        CROSS JOIN LATERAL aclexplode(service_column.attacl) service_acl
        WHERE service_column.attrelid = c.oid
          AND service_column.attnum = a.attnum
          AND service_column.attacl IS NOT NULL
          AND service_acl.grantee = v_service_role_oid
          AND service_acl.privilege_type = source_acl.privilege_type
      )
  ) THEN
    RAISE EXCEPTION '停止: PUBLIC/anon列ACL撤去がservice_role列権限を減らす可能性があります';
  END IF;

  -- Column ACLs are independently effective and are not removed by a table-level REVOKE.
  -- Remove PUBLIC/anon column rights explicitly; role inheritance is checked below and fails closed.
  FOR v_column IN
    SELECT a.attname, acl.privilege_type,
           CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE 'anon' END AS grantee_name
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN LATERAL aclexplode(a.attacl) AS acl
    WHERE c.oid = 'public.okrs'::regclass AND a.attacl IS NOT NULL
      AND acl.grantee IN (0, to_regrole('anon')::oid)
  LOOP
    EXECUTE format('REVOKE %s (%I) ON TABLE public.okrs FROM %s',
                   v_column.privilege_type, v_column.attname, v_column.grantee_name);
  END LOOP;

  -- 列挙した全権限がこの時点で有効であることを確認し、適用後も維持を検証する。
  FOREACH v_privilege IN ARRAY v_service_privileges LOOP
    IF NOT has_table_privilege('service_role', 'public.okrs', v_privilege) THEN
      RAISE EXCEPTION '停止: service_roleの % 権限を確認できません', v_privilege;
    END IF;
  END LOOP;

  -- 公開・匿名の直接アクセスを除去。authenticatedは過剰な3権限だけを除く。
  REVOKE ALL PRIVILEGES ON TABLE public.okrs FROM PUBLIC, anon;
  REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLE public.okrs FROM authenticated;

  -- PUBLIC ACLからauthenticatedに継承されていた場合も、precheckで実効trueを確認した
  -- 4つの業務CRUDだけをauthenticatedへ明示付与し、従来の実効権限を保つ。
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.okrs TO authenticated;

  -- 期待する実効状態を満たさなければDO/transaction全体を失敗させ、変更をrollbackする。
  FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
    IF NOT has_table_privilege('authenticated', 'public.okrs', v_privilege) THEN
      RAISE EXCEPTION '検証失敗: authenticatedの % が維持されていません', v_privilege;
    END IF;
  END LOOP;
  FOREACH v_privilege IN ARRAY v_unwanted LOOP
    IF has_table_privilege('authenticated', 'public.okrs', v_privilege) THEN
      RAISE EXCEPTION '検証失敗: authenticatedの % がまだ有効です（別role経由の可能性）', v_privilege;
    END IF;
  END LOOP;
  -- anonは通常のCRUDを含め、全対象権限がなくなったことを確認する。
  FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES'] LOOP
    IF has_table_privilege('anon', 'public.okrs', v_privilege) THEN
      RAISE EXCEPTION '検証失敗: anonの % がまだ有効です（別role経由の可能性）', v_privilege;
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN LATERAL aclexplode(a.attacl) acl
    WHERE c.oid = 'public.okrs'::regclass AND a.attacl IS NOT NULL AND acl.grantee = 0
  ) THEN
    RAISE EXCEPTION '検証失敗: PUBLICへの列単位ACLが残っています';
  END IF;
  FOR v_column IN
    SELECT a.attname
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE c.oid = 'public.okrs'::regclass
  LOOP
    FOREACH v_privilege IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
      IF has_column_privilege('anon', 'public.okrs', v_column.attname, v_privilege) THEN
        RAISE EXCEPTION '検証失敗: anonの列 % / % 権限がまだ有効です', v_column.attname, v_privilege;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH v_privilege IN ARRAY v_service_privileges LOOP
    IF NOT has_table_privilege('service_role', 'public.okrs', v_privilege) THEN
      RAISE EXCEPTION '検証失敗: service_roleの % が維持されていません', v_privilege;
    END IF;
  END LOOP;
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    CROSS JOIN LATERAL aclexplode(c.relacl) acl
    WHERE c.oid = 'public.okrs'::regclass AND c.relacl IS NOT NULL AND acl.grantee = 0
  ) THEN
    RAISE EXCEPTION '検証失敗: PUBLICへの明示ACLが残っています';
  END IF;
END;
$apply$;
COMMIT;

-- COMMIT後、20261207_okrs_acl_emergency_postcheck.sqlを実行して適用前結果と比較する。
-- 失敗があればtransactionはcommitされない。承認前にgateをtrueへ変更しないこと。

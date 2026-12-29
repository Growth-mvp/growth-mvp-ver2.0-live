-- Guarded rollback of 20261230_nisshin_stage3_kr_restore.sql.
-- Same PostgreSQL session is required because the restore's backup is session-local.
BEGIN;
DO $$
DECLARE
  v_strategy jsonb;
  v_company uuid := '13ebfcc1-a6dc-4cda-98a9-8a218b136059';
  v_strategy_id uuid := 'a829c46e-b8b0-4c8e-bdad-a590a6bbe8e3';
  b record;
  v_di integer;
  v_pi integer;
BEGIN
  IF to_regclass('pg_temp.nisshin_kr_restore_backup') IS NULL
     OR (SELECT count(*) FROM pg_temp.nisshin_kr_restore_backup)<>2 THEN
    RAISE EXCEPTION 'STOP: same-session repair backup missing';
  END IF;
  SELECT departments INTO v_strategy FROM public.strategy_data
  WHERE id=v_strategy_id AND company_id=v_company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'STOP: target strategy missing'; END IF;
  FOR b IN SELECT * FROM pg_temp.nisshin_kr_restore_backup LOOP
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_strategy) d, jsonb_array_elements(d->'projects') p
      WHERE p->>'id'=b.project_id AND p=b.new_project
    ) THEN RAISE EXCEPTION 'STOP: project % differs from repaired snapshot', b.project_id; END IF;
    SELECT d.ordinality-1, p.ordinality-1 INTO v_di,v_pi
    FROM jsonb_array_elements(v_strategy) WITH ORDINALITY d(value,ordinality),
         jsonb_array_elements(d.value->'projects') WITH ORDINALITY p(value,ordinality)
    WHERE p.value->>'id'=b.project_id;
    v_strategy := jsonb_set(v_strategy, ARRAY[v_di::text,'projects',v_pi::text], b.old_project, false);
  END LOOP;
  UPDATE public.strategy_data SET departments=v_strategy
  WHERE id=v_strategy_id AND company_id=v_company;
END $$;
COMMIT;

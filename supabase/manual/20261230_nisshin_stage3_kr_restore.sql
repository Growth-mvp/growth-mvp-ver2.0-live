-- Targeted one-time repair. Run only after the matching precheck, on the same DB session.
-- Fail-closed: company/strategy/revision, exactly two expected source candidates, source KR
-- counts, current broken legacy values, and empty okrsV2 must all match before any write.
BEGIN;
CREATE TEMP TABLE nisshin_kr_restore_backup (
  project_id text PRIMARY KEY,
  old_project jsonb NOT NULL,
  new_project jsonb NOT NULL
) ON COMMIT PRESERVE ROWS;

DO $$
DECLARE
  v_strategy jsonb;
  v_revision integer;
  v_company uuid := '13ebfcc1-a6dc-4cda-98a9-8a218b136059';
  v_strategy_id uuid := 'a829c46e-b8b0-4c8e-bdad-a590a6bbe8e3';
  v_targets text[] := ARRAY['p-np-5d6aa831','p-np-e4103049'];
  v_project_id text;
  v_candidate_id text;
  v_source jsonb;
  v_departments jsonb;
  v_dept_idx integer;
  v_proj_idx integer;
  v_project jsonb;
  v_krs jsonb;
  v_legacy jsonb;
  v_kr jsonb;
  v_label text;
  v_kr_idx integer;
BEGIN
  SELECT departments, revision INTO v_strategy, v_revision
  FROM public.strategy_data WHERE id=v_strategy_id AND company_id=v_company FOR UPDATE;
  IF NOT FOUND OR v_revision <> 512 THEN RAISE EXCEPTION 'STOP: expected strategy revision 512'; END IF;

  IF (SELECT count(*) FROM public.stage3_strategy_books b,
      jsonb_array_elements(b.state->'drafts') d,
      jsonb_array_elements(d->'newProjects') c
      WHERE b.strategy_id=v_strategy_id AND b.company_id=v_company
        AND d->>'draftId'='draft-de96e627-674b-4093-89e0-92d1ea3cec44'
        AND c->>'candidateId' IN ('np-5d6aa831','np-e4103049')) <> 2
  THEN RAISE EXCEPTION 'STOP: source candidate set differs'; END IF;

  FOREACH v_project_id IN ARRAY v_targets LOOP
    v_candidate_id := substring(v_project_id from 3);
    SELECT c->'project' INTO v_source
    FROM public.stage3_strategy_books b,
         jsonb_array_elements(b.state->'drafts') d,
         jsonb_array_elements(d->'newProjects') c
    WHERE b.strategy_id=v_strategy_id AND b.company_id=v_company
      AND d->>'draftId'='draft-de96e627-674b-4093-89e0-92d1ea3cec44'
      AND c->>'candidateId'=v_candidate_id;
    v_krs := coalesce(v_source #> '{okrs,0,keyResults}', '[]'::jsonb);
    IF jsonb_typeof(v_krs)<>'array' OR jsonb_array_length(v_krs)<>3 THEN
      RAISE EXCEPTION 'STOP: expected exactly three source KRs for %', v_candidate_id;
    END IF;

    v_dept_idx := NULL; v_proj_idx := NULL;
    SELECT d.ordinality-1, p.ordinality-1, p.value
    INTO v_dept_idx, v_proj_idx, v_project
    FROM jsonb_array_elements(v_strategy) WITH ORDINALITY d(value, ordinality),
         jsonb_array_elements(d.value->'projects') WITH ORDINALITY p(value, ordinality)
    WHERE p.value->>'id'=v_project_id;
    IF v_project IS NULL OR coalesce(v_project->'okrsV2','[]'::jsonb)<>'[]'::jsonb
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(v_project #> '{okrs,0,keyResults}','[]'::jsonb)) x WHERE x #>> '{}' <> '[object Object]')
       OR jsonb_array_length(coalesce(v_project #> '{okrs,0,keyResults}','[]'::jsonb))<>3 THEN
      RAISE EXCEPTION 'STOP: formal project % no longer matches the inspected broken state', v_project_id;
    END IF;

    -- Preserve each source KR definition. Only add a deterministic ID when the source has none.
    v_legacy := '[]'::jsonb;
    FOR v_kr, v_kr_idx IN SELECT value, ordinality::integer FROM jsonb_array_elements(v_krs) WITH ORDINALITY LOOP
      v_label := coalesce(v_kr->>'label',v_kr->>'name',v_kr->>'title',v_kr->>'statement',v_kr->>'text');
      IF nullif(btrim(v_label),'') IS NULL THEN RAISE EXCEPTION 'STOP: source KR has no label'; END IF;
      IF nullif(v_kr->>'id','') IS NULL THEN
        v_kr := jsonb_set(v_kr, '{id}', to_jsonb('kr-'||v_candidate_id||'-'||v_kr_idx), true);
      END IF;
      v_krs := jsonb_set(v_krs, ARRAY[(v_kr_idx-1)::text], v_kr, false);
      v_legacy := v_legacy || jsonb_build_array(v_label);
    END LOOP;
    v_project := jsonb_set(v_project, '{okrsV2}', v_krs, true);
    v_project := jsonb_set(v_project, '{okrs,0,keyResults}', v_legacy, true);
    INSERT INTO nisshin_kr_restore_backup VALUES (v_project_id,
      (SELECT p.value FROM jsonb_array_elements(v_strategy) d, jsonb_array_elements(d->'projects') p WHERE p->>'id'=v_project_id), v_project);
    v_strategy := jsonb_set(v_strategy, ARRAY[v_dept_idx::text,'projects',v_proj_idx::text], v_project, false);
  END LOOP;

  UPDATE public.strategy_data SET departments=v_strategy
  WHERE id=v_strategy_id AND company_id=v_company AND revision=512;
  IF NOT FOUND THEN RAISE EXCEPTION 'STOP: strategy changed during repair'; END IF;
END $$;
COMMIT;

-- Keep the session open so the temp backup remains available for the guarded rollback script.

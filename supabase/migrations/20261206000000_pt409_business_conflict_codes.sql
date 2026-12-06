-- 業務上の競合・状態不一致を、SQLSTATE 40001（serialization_failure）から PT409 に変える。
-- 40001 を PostgREST が一時的な障害として再試行し、1回のAPI要求が多数のトランザクションに分かれて CPU を消費していた。
-- PT409 は PostgREST が HTTP 409 として返す（再試行されない）。関数の本文・引数・権限・SECURITY DEFINER・search_path は変えない。
-- 対象は業務上の意図的な競合だけ。PostgreSQL 自身の serialization_failure は対象外。
-- 1トランザクションで実行する。適用前の状態の保存は supabase/manual/20261206_pt409_precheck.sql で行うこと。
begin;

-- 1) STAGE4 の保存先ガード（版番号・状態の不一致）
create or replace function public.stage4_plan_documents_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if not exists (
      select 1
      from public.strategy_data s,
           jsonb_array_elements(coalesce(s.departments, '[]'::jsonb)) d,
           jsonb_array_elements(coalesce(d -> 'projects', '[]'::jsonb)) p
      where s.id = new.strategy_id
        and s.company_id = new.company_id
        and p ->> 'id' = new.project_id
    ) then
      raise exception 'stage4_plan_documents: project is not in the strategy of the company'
        using errcode = '42501';
    end if;
    if new.status = 'DRAFT' and new.ai_draft = '{}'::jsonb then
      raise exception 'stage4_plan_documents: a draft needs its AI content'
        using errcode = '23514';
    end if;
    new.version := 1;
    new.adopted := false;
    new.adoption := null;
    new.started := false;
    new.start_info := null;
    return new;
  end if;

  if new.company_id <> old.company_id
     or new.strategy_id <> old.strategy_id
     or new.project_id <> old.project_id
     or new.created_by <> old.created_by
     or new.created_at <> old.created_at then
    raise exception 'stage4_plan_documents: key and creator are immutable'
      using errcode = '42501';
  end if;

  if old.status = 'DRAFT' then
    if new.status <> 'DRAFT' then
      raise exception 'stage4_plan_documents: a draft cannot return to generation'
        using errcode = '42501';
    end if;
  elsif old.status = 'GENERATING' then
    if new.status not in ('DRAFT', 'GENERATION_FAILED') then
      raise exception 'stage4_plan_documents: invalid generation transition'
        using errcode = '42501';
    end if;
  elsif old.status = 'GENERATION_FAILED' then
    if new.status <> 'GENERATING' then
      raise exception 'stage4_plan_documents: a failed generation can only be retried'
        using errcode = '42501';
    end if;
  end if;

  if new.status is distinct from old.status then
    if new.version <> old.version then
      raise exception 'stage4_plan_documents: a status change keeps the version'
        using errcode = 'PT409';
    end if;
  elsif new.version <> old.version + 1 then
    raise exception 'stage4_plan_documents: version must advance by one'
      using errcode = 'PT409';
  end if;

  -- 利用者の修正が変わったら、採用・実行開始・規制の判断を解除する（修正版は改めて確認する）。解除前の記録は履歴に残る
  if new.status <> 'DRAFT' or new.user_edits is distinct from old.user_edits or (old.status = 'DRAFT' and new.ai_draft is distinct from old.ai_draft) then
    new.adopted := false;
    new.adoption := null;
    new.started := false;
    new.start_info := null;
    new.regulatory := '{}'::jsonb;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

-- 2) STAGE3 の確定（版・revision の不一致）
create or replace function public.stage3_confirm_strategy_book(
  p_company_id uuid,
  p_strategy_id uuid,
  p_actor_user_id uuid,
  p_expected_revision integer,
  p_expected_version integer,
  p_departments jsonb,
  p_state jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text;
  v_revision integer;
  v_version integer;
  v_new_revision integer;
begin
  select cm.role into v_role
  from public.company_members cm
  where cm.company_id = p_company_id and cm.user_id = p_actor_user_id;
  if v_role is null or v_role not in ('admin', 'manager') then
    raise exception 'insufficient_role' using errcode = '42501';
  end if;

  if p_state ->> 'status' is distinct from 'confirmed' then
    raise exception 'invalid_state' using errcode = '22023';
  end if;
  if jsonb_typeof(p_departments) is distinct from 'array' then
    raise exception 'invalid_departments' using errcode = '22023';
  end if;

  select s.revision into v_revision
  from public.strategy_data s
  where s.id = p_strategy_id and s.company_id = p_company_id
  for update;
  if not found then
    raise exception 'strategy_mismatch' using errcode = '42501';
  end if;
  if v_revision <> p_expected_revision then
    raise exception 'revision_changed' using errcode = 'PT409';
  end if;

  select b.version into v_version
  from public.stage3_strategy_books b
  where b.strategy_id = p_strategy_id and b.company_id = p_company_id
  for update;
  if not found or v_version <> p_expected_version then
    raise exception 'version_conflict' using errcode = 'PT409';
  end if;

  -- trg_strategy_data_bump_revision が revision を上げる（適用前の確認で存在を保証）
  update public.strategy_data
  set departments = p_departments
  where id = p_strategy_id and company_id = p_company_id;

  select s.revision into v_new_revision
  from public.strategy_data s
  where s.id = p_strategy_id;

  update public.stage3_strategy_books
  set state = p_state,
      version = v_version + 1,
      updated_by = p_actor_user_id,
      updated_at = now()
  where strategy_id = p_strategy_id and company_id = p_company_id;

  return jsonb_build_object('revision', v_new_revision, 'version', v_version + 1);
end;
$$;

-- 3) 組織変革：STAGE3/4 への反映候補の送信
CREATE OR REPLACE FUNCTION public.org_alignment_send_stage_handoff(
  p_company uuid, p_actor uuid, p_topic uuid, p_stage text, p_published_at timestamptz
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_topic public.org_alignment_shared_topics%ROWTYPE;
  v_action jsonb;
  v_candidate uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF p_stage IS NULL OR p_stage NOT IN ('stage3', 'stage4') THEN
    RAISE EXCEPTION 'invalid_stage' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_topic FROM public.org_alignment_shared_topics
  WHERE id = p_topic AND company_id = p_company AND publication_state = 'published'
    AND source_alignment_insight_id IS NULL
    AND nullif(btrim(alignment_result), '') IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'topic_unavailable' USING ERRCODE = 'P0002'; END IF;
  IF v_topic.published_at IS DISTINCT FROM p_published_at OR p_published_at IS NULL THEN
    RAISE EXCEPTION 'publication_changed' USING ERRCODE = 'PT409';
  END IF;

  v_action := v_topic.next_actions -> 0;
  -- 下書きや依頼の情報は参照せず、公開された対応だけを候補にする。
  INSERT INTO public.org_alignment_stage_reflection_candidates
    (company_id, shared_topic_id, target_stage, candidate_type, title, summary, objective, owner, due_date, source_published_at)
  VALUES (p_company, p_topic, p_stage, CASE WHEN p_stage = 'stage3' THEN 'project' ELSE 'okr' END,
    coalesce(nullif(v_action ->> 'title', ''), v_topic.title), v_topic.alignment_result,
    CASE WHEN p_stage = 'stage4' THEN coalesce(nullif(v_action ->> 'title', ''), v_topic.title) END,
    nullif(v_action ->> 'owner', ''), (nullif(v_action ->> 'dueDate', ''))::date, p_published_at)
  ON CONFLICT (shared_topic_id, target_stage) WHERE source_published_at IS NOT NULL
  DO UPDATE SET title = excluded.title, summary = excluded.summary, objective = excluded.objective,
    owner = excluded.owner, due_date = excluded.due_date, source_published_at = excluded.source_published_at,
    status = 'pending', updated_at = now()
  WHERE org_alignment_stage_reflection_candidates.status = 'pending'
    AND org_alignment_stage_reflection_candidates.source_published_at IS DISTINCT FROM excluded.source_published_at
  RETURNING id INTO v_candidate;

  IF v_candidate IS NULL THEN
    SELECT id INTO v_candidate FROM public.org_alignment_stage_reflection_candidates
    WHERE company_id = p_company AND shared_topic_id = p_topic AND target_stage = p_stage
      AND source_published_at IS NOT NULL;
  END IF;
  RETURN v_candidate;
END $$;

-- 4) 組織変革：反映候補の採用（STAGE3/4 の保存先への接続）
CREATE OR REPLACE FUNCTION public.org_alignment_adopt_stage_handoff(
  p_company uuid, p_actor uuid, p_candidate uuid, p_stage text, p_strategy uuid, p_project text, p_document_plan boolean,
  p_source_published_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_topic_id uuid;
  v_published_at timestamptz;
  v_candidate public.org_alignment_stage_reflection_candidates%ROWTYPE;
  v_departments jsonb;
  v_project jsonb;
  v_department text;
  v_saved boolean := false;
  v_destination jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role IN ('admin', 'manager')) THEN
    RAISE EXCEPTION 'not_editor' USING ERRCODE = '42501';
  END IF;

  SELECT shared_topic_id INTO v_topic_id FROM public.org_alignment_stage_reflection_candidates
  WHERE id = p_candidate AND company_id = p_company AND target_stage = p_stage AND source_published_at IS NOT NULL;
  SELECT published_at INTO v_published_at FROM public.org_alignment_shared_topics
  WHERE id = v_topic_id AND company_id = p_company AND publication_state = 'published' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'candidate_unavailable' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_candidate FROM public.org_alignment_stage_reflection_candidates WHERE id = p_candidate FOR UPDATE;
  IF v_candidate.status = 'accepted' THEN
    IF v_candidate.adopted_destination ->> 'strategyId' = p_strategy::text
      AND v_candidate.adopted_destination ->> 'projectId' = p_project THEN
      RETURN v_candidate.adopted_destination;
    END IF;
    RAISE EXCEPTION 'already_linked' USING ERRCODE = 'PT409';
  END IF;
  IF v_candidate.status <> 'pending' OR v_candidate.source_published_at IS DISTINCT FROM v_published_at
    OR v_candidate.source_published_at IS DISTINCT FROM p_source_published_at THEN
    RAISE EXCEPTION 'publication_changed' USING ERRCODE = 'PT409';
  END IF;

  SELECT departments INTO v_departments FROM public.strategy_data
  WHERE id = p_strategy AND company_id = p_company FOR SHARE;
  IF NOT FOUND OR jsonb_typeof(v_departments) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'destination_unavailable' USING ERRCODE = 'P0002';
  END IF;
  BEGIN
    SELECT project, department ->> 'name' INTO STRICT v_project, v_department
    FROM jsonb_array_elements(v_departments) department
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(department -> 'projects') = 'array' THEN department -> 'projects' ELSE '[]'::jsonb END
    ) project
    WHERE project ->> 'id' = p_project;
  EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE EXCEPTION 'destination_unavailable' USING ERRCODE = 'P0002';
  END;
  IF nullif(btrim(v_project ->> 'title'), '') IS NULL OR nullif(btrim(v_department), '') IS NULL
    OR coalesce(v_project #>> '{lifecycle,status}', 'ACTIVE') IN ('EXCLUDED', 'STOPPED') THEN
    RAISE EXCEPTION 'destination_unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF p_stage = 'stage4' THEN
    IF p_document_plan THEN
      -- 文書型の表は従来版の環境には存在しない。
      IF to_regclass('public.stage4_plan_documents') IS NOT NULL THEN
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.stage4_plan_documents
          WHERE company_id = $1 AND strategy_id = $2 AND project_id = $3 AND status = ''DRAFT'' FOR SHARE)'
          INTO v_saved USING p_company, p_strategy, p_project;
      END IF;
    ELSE
      SELECT EXISTS (SELECT 1 FROM public.okrs WHERE company_id = p_company
        AND strategy_id = p_strategy AND project_id = p_project AND NOT coalesce(is_deleted, false) FOR SHARE)
        OR coalesce(v_project ->> 'planStatus' IN ('review', 'approved'), false) INTO v_saved;
    END IF;
    IF NOT v_saved THEN RAISE EXCEPTION 'plan_not_saved' USING ERRCODE = 'PT409'; END IF;
  END IF;

  v_destination := jsonb_build_object('strategyId', p_strategy, 'projectId', p_project,
    'projectTitle', v_project ->> 'title', 'departmentName', v_department);
  UPDATE public.org_alignment_stage_reflection_candidates
  SET status = 'accepted', adopted_destination = v_destination, accepted_at = now(), updated_at = now()
  WHERE id = p_candidate AND company_id = p_company;
  RETURN v_destination;
END $$;

-- 5) 組織変革：論点の下書きの保存・公開・非公開
CREATE OR REPLACE FUNCTION public.org_alignment_save_topic_draft(
  p_company uuid, p_actor uuid, p_topic uuid, p_revision integer, p_action text, p_content jsonb
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_revision integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('save', 'publish', 'hide') THEN
    RAISE EXCEPTION 'invalid_action' USING ERRCODE = '22023';
  END IF;

  -- 依頼由来の下書きは、依頼が削除されて request_id が NULL になっても公開できない。手動作成は関連件数0で区別する。
  IF p_action = 'publish' AND NOT EXISTS (
    SELECT 1 FROM public.org_alignment_topic_drafts d
    JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id
    WHERE d.topic_id = p_topic AND d.company_id = p_company
      AND (d.request_id IS NOT NULL OR t.related_case_count = 0)
  ) THEN
    RAISE EXCEPTION 'publication_source_missing' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.org_alignment_topic_drafts
  SET content = CASE WHEN p_action = 'hide' THEN content ELSE p_content END,
      revision = revision + 1,
      updated_at = now()
  WHERE topic_id = p_topic AND company_id = p_company AND revision = p_revision
  RETURNING revision INTO v_revision;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'draft_changed' USING ERRCODE = 'PT409';
  END IF;

  IF p_action = 'publish' THEN
    UPDATE public.org_alignment_shared_topics
    SET title = p_content->>'title',
        summary = p_content->>'summary',
        company_axis = p_content->>'companyAxis',
        alignment_result = p_content->>'decision',
        next_actions = CASE WHEN length(p_content->>'actionTitle') > 0 THEN
          jsonb_build_array(jsonb_build_object(
            'title', p_content->>'actionTitle',
            'owner', p_content->>'actionOwner',
            'dueDate', p_content->>'actionDueDate',
            'status', '未着手'))
          ELSE '[]'::jsonb END,
        publication_state = 'published',
        visibility = 'company',
        status = CASE WHEN status IN ('published', 'in_alignment') THEN 'action_planned' ELSE status END,
        published_by = p_actor,
        published_at = now(),
        updated_at = now()
    WHERE id = p_topic AND company_id = p_company;
  ELSIF p_action = 'hide' THEN
    UPDATE public.org_alignment_shared_topics
    SET publication_state = 'hidden', visibility = 'draft', updated_at = now()
    WHERE id = p_topic AND company_id = p_company;
  END IF;

  RETURN v_revision;
END
$$;

-- 6) 組織変革：依頼からのAI論点案の保存
CREATE OR REPLACE FUNCTION public.org_alignment_store_generated_topic(
  p_company uuid, p_actor uuid, p_request uuid, p_expected_revision integer, p_content jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  v_topic uuid;
  v_revision integer;
  v_state text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_content) IS DISTINCT FROM 'object' OR EXISTS (
    SELECT 1 FROM unnest(ARRAY['title', 'summary', 'companyAxis', 'decision']) AS required(field)
    WHERE jsonb_typeof(p_content->field) IS DISTINCT FROM 'string' OR btrim(p_content->>field) = ''
  ) THEN
    RAISE EXCEPTION 'invalid_topic_content' USING ERRCODE = '22023';
  END IF;

  -- 同じ依頼の初回生成を直列化する。個別依頼の対応状態は読み書きしない。
  PERFORM 1 FROM public.org_alignment_requests
  WHERE id = p_request AND company_id = p_company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'request_not_found' USING ERRCODE = 'P0002'; END IF;

  SELECT d.topic_id, d.revision, t.publication_state INTO v_topic, v_revision, v_state
  FROM public.org_alignment_topic_drafts d
  JOIN public.org_alignment_shared_topics t ON t.id = d.topic_id AND t.company_id = d.company_id
  WHERE d.request_id = p_request AND d.company_id = p_company FOR UPDATE OF d;
  IF v_revision IS DISTINCT FROM p_expected_revision OR v_state = 'published' THEN
    RAISE EXCEPTION 'draft_changed' USING ERRCODE = 'PT409';
  END IF;

  IF v_topic IS NULL THEN
    INSERT INTO public.org_alignment_shared_topics (company_id, title, status, visibility, publication_state, related_case_count)
    VALUES (p_company, '全社論点の下書き', 'in_alignment', 'draft', 'draft', 1) RETURNING id INTO v_topic;
    INSERT INTO public.org_alignment_topic_drafts (topic_id, company_id, request_id, content, revision)
    VALUES (v_topic, p_company, p_request, p_content, 1) RETURNING revision INTO v_revision;
  ELSE
    v_revision := public.org_alignment_save_topic_draft(p_company, p_actor, v_topic, v_revision, 'save', p_content);
  END IF;
  RETURN jsonb_build_object('topicId', v_topic, 'revision', v_revision);
END
$$;

-- 7) 組織変革：論点の更新（承認・公開・差し戻し）
CREATE OR REPLACE FUNCTION public.org_alignment_save_topic_update(
  p_company uuid, p_actor uuid, p_topic uuid, p_update uuid, p_revision integer,
  p_action text, p_payload jsonb, p_reviewed boolean
) RETURNS TABLE (id uuid, revision integer, approval_status text, published_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_revision integer; v_status text; v_published timestamptz;
BEGIN
  IF p_action NOT IN ('save', 'request_approval', 'publish', 'reject') THEN
    RAISE EXCEPTION 'invalid_action' USING ERRCODE = '22023';
  END IF;
  IF NOT public.org_alignment_is_topic_editor(p_company, p_actor, p_topic) THEN
    RAISE EXCEPTION 'not_topic_editor' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.org_alignment_shared_topics t
    WHERE t.id = p_topic AND t.company_id = p_company AND (
      t.publication_state = 'published' OR (t.publication_state IS NULL AND t.visibility = 'company'
        AND t.status IN ('published', 'in_alignment', 'action_planned', 'reflected', 'reflected_to_strategy', 'closed', 'resolved'))
    )) THEN
    RAISE EXCEPTION 'topic_unavailable' USING ERRCODE = 'P0002';
  END IF;
  IF p_action IN ('publish', 'reject') AND NOT EXISTS (
    SELECT 1 FROM public.company_members WHERE company_id = p_company AND user_id = p_actor AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF p_action = 'publish' AND p_reviewed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'review_required' USING ERRCODE = '22023';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR length(p_payload::text) > 50000 THEN
    RAISE EXCEPTION 'invalid_payload' USING ERRCODE = '22023';
  END IF;

  IF p_update IS NULL THEN
    IF p_action IN ('publish', 'reject') OR coalesce(p_revision, 0) <> 0 THEN
      RAISE EXCEPTION 'update_changed' USING ERRCODE = 'PT409';
    END IF;
    INSERT INTO public.org_alignment_topic_updates (company_id, topic_id, payload, authored_by,
      approval_status, revision, updated_at)
    VALUES (p_company, p_topic, p_payload, p_actor,
      CASE WHEN p_action = 'request_approval' THEN 'pending_approval' ELSE 'draft' END, 1, now())
    RETURNING org_alignment_topic_updates.id, org_alignment_topic_updates.revision,
      org_alignment_topic_updates.approval_status, org_alignment_topic_updates.published_at
    INTO v_id, v_revision, v_status, v_published;
  ELSE
    UPDATE public.org_alignment_topic_updates u SET payload = p_payload,
      approval_status = CASE
        WHEN p_action = 'request_approval' THEN 'pending_approval'
        WHEN p_action = 'publish' THEN 'published'
        WHEN p_action = 'reject' THEN 'rejected'
        ELSE 'draft' END,
      revision = u.revision + 1, updated_at = now(),
      approved_by = CASE WHEN p_action = 'publish' THEN p_actor ELSE u.approved_by END,
      published_at = CASE WHEN p_action = 'publish' THEN now() ELSE u.published_at END
    WHERE u.id = p_update AND u.company_id = p_company AND u.topic_id = p_topic
      AND u.revision = p_revision
      AND (p_action NOT IN ('publish', 'reject') OR u.approval_status = 'pending_approval')
    RETURNING u.id, u.revision, u.approval_status, u.published_at
    INTO v_id, v_revision, v_status, v_published;
    IF v_id IS NULL THEN RAISE EXCEPTION 'update_changed' USING ERRCODE = 'PT409'; END IF;
  END IF;
  RETURN QUERY SELECT v_id, v_revision, v_status, v_published;
END $$;

NOTIFY pgrst, 'reload schema';

do $$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    insert into supabase_migrations.schema_migrations (version, name)
    values ('20261206000000', 'pt409_business_conflict_codes')
    on conflict do nothing;
  end if;
end
$$;

commit;

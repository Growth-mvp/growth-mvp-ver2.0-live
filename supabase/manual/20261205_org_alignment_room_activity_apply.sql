-- SQL Editor用。全社すり合わせルーム活動構造を適用し、Supabase migration履歴へ記録する。
-- 事前確認済みプロジェクト yuerkbxpivdhaikrnsar / main PRODUCTION 向け。
BEGIN;
DO $pre$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NULL THEN
    RAISE EXCEPTION 'precondition: migration history is missing';
  END IF;
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261205000200') THEN
    RAISE EXCEPTION 'already_applied: 20261205000200 is already recorded';
  END IF;
  IF (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version IN
    ('20261204000000','20261204000100','20261204000200','20261204000300','20261205000000','20261205000100')) <> 6 THEN
    RAISE EXCEPTION 'precondition: expected six prerequisite migrations';
  END IF;
  IF to_regclass('public.org_alignment_shared_topics') IS NULL
     OR to_regclass('public.org_alignment_topic_owners') IS NOT NULL
     OR to_regclass('public.org_alignment_topic_meetings') IS NOT NULL
     OR to_regclass('public.org_alignment_topic_meeting_invitees') IS NOT NULL
     OR to_regclass('public.org_alignment_topic_meeting_private_notes') IS NOT NULL
     OR to_regclass('public.org_alignment_topic_updates') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
       AND table_name='org_alignment_shared_topics' AND column_name IN ('closed_at','closed_by')) THEN
    RAISE EXCEPTION 'precondition: target schema is partial or unavailable';
  END IF;
END
$pre$;

-- 全社すり合わせ: テーマ責任者、開催、出欠、非公開メモ、公開活動を追加する。
-- 公開テーマ本体の published_at は活動更新で変更しない（STAGE3/4候補の版識別を維持）。

CREATE TABLE public.org_alignment_topic_owners (
  topic_id uuid PRIMARY KEY REFERENCES public.org_alignment_shared_topics(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  assigned_by uuid NOT NULL REFERENCES auth.users(id),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (topic_id, company_id)
);

CREATE TABLE public.org_alignment_topic_meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  topic_id uuid NOT NULL REFERENCES public.org_alignment_shared_topics(id) ON DELETE CASCADE,
  organizer_id uuid NOT NULL REFERENCES auth.users(id),
  starts_at timestamptz NOT NULL,
  location text NOT NULL DEFAULT '',
  agenda text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'announced' CHECK (status IN ('announced', 'cancelled')),
  announced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, company_id)
);

CREATE INDEX org_alignment_topic_meetings_public_idx
  ON public.org_alignment_topic_meetings (company_id, topic_id, starts_at)
  WHERE status = 'announced';

CREATE TABLE public.org_alignment_topic_meeting_invitees (
  meeting_id uuid NOT NULL REFERENCES public.org_alignment_topic_meetings(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  invited_by uuid NOT NULL REFERENCES auth.users(id),
  response text NOT NULL DEFAULT 'pending' CHECK (response IN ('pending', 'accepted', 'declined')),
  responded_at timestamptz,
  invited_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, user_id)
);

CREATE TABLE public.org_alignment_topic_meeting_private_notes (
  meeting_id uuid PRIMARY KEY REFERENCES public.org_alignment_topic_meetings(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  notes text NOT NULL DEFAULT '',
  updated_by uuid NOT NULL REFERENCES auth.users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.org_alignment_topic_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  topic_id uuid NOT NULL REFERENCES public.org_alignment_shared_topics(id) ON DELETE CASCADE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  approval_status text NOT NULL DEFAULT 'draft'
    CHECK (approval_status IN ('draft', 'pending_approval', 'published', 'rejected')),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  authored_by uuid NOT NULL REFERENCES auth.users(id),
  approved_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE (id, company_id)
);

CREATE INDEX org_alignment_topic_updates_public_idx
  ON public.org_alignment_topic_updates (company_id, topic_id, published_at DESC)
  WHERE approval_status = 'published';

ALTER TABLE public.org_alignment_shared_topics
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN closed_by uuid REFERENCES auth.users(id);

DO $$
DECLARE v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'org_alignment_topic_owners', 'org_alignment_topic_meetings',
    'org_alignment_topic_meeting_invitees', 'org_alignment_topic_meeting_private_notes',
    'org_alignment_topic_updates'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', v_table);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', v_table);
  END LOOP;
END $$;

CREATE FUNCTION public.org_alignment_is_topic_editor(p_company uuid, p_actor uuid, p_topic uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin'
  ) OR EXISTS (
    SELECT 1 FROM public.org_alignment_topic_owners
    WHERE company_id = p_company AND topic_id = p_topic AND owner_user_id = p_actor
  );
$$;

CREATE FUNCTION public.org_alignment_assign_topic_owner(
  p_company uuid, p_actor uuid, p_topic uuid, p_owner uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.org_alignment_shared_topics t
    WHERE t.id = p_topic AND t.company_id = p_company AND (
      t.publication_state = 'published' OR (t.publication_state IS NULL AND t.visibility = 'company'
        AND t.status IN ('published', 'in_alignment', 'action_planned', 'reflected', 'reflected_to_strategy', 'closed', 'resolved'))
    )) THEN
    RAISE EXCEPTION 'topic_unavailable' USING ERRCODE = 'P0002';
  END IF;
  IF p_owner IS NULL THEN
    DELETE FROM public.org_alignment_topic_owners WHERE topic_id = p_topic AND company_id = p_company;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_owner) THEN
    RAISE EXCEPTION 'owner_not_member' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.org_alignment_topic_owners (topic_id, company_id, owner_user_id, assigned_by)
  VALUES (p_topic, p_company, p_owner, p_actor)
  ON CONFLICT (topic_id) DO UPDATE SET owner_user_id = excluded.owner_user_id,
    assigned_by = excluded.assigned_by, assigned_at = now();
END $$;

CREATE FUNCTION public.org_alignment_save_topic_meeting(
  p_company uuid, p_actor uuid, p_topic uuid, p_meeting uuid,
  p_starts_at timestamptz, p_location text, p_agenda text, p_invitees uuid[]
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_meeting uuid; v_invitee uuid;
BEGIN
  IF NOT public.org_alignment_is_topic_editor(p_company, p_actor, p_topic) THEN
    RAISE EXCEPTION 'not_topic_editor' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.org_alignment_shared_topics
    WHERE id = p_topic AND company_id = p_company AND (
      publication_state = 'published' OR (publication_state IS NULL AND visibility = 'company'
        AND status IN ('published', 'in_alignment', 'action_planned', 'reflected', 'reflected_to_strategy', 'closed', 'resolved'))
    )) THEN
    RAISE EXCEPTION 'topic_unavailable' USING ERRCODE = 'P0002';
  END IF;
  IF p_starts_at IS NULL OR length(coalesce(p_location, '')) > 500 OR length(coalesce(p_agenda, '')) > 4000
    OR coalesce(cardinality(p_invitees), 0) > 100 THEN
    RAISE EXCEPTION 'invalid_meeting' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(coalesce(p_invitees, '{}'::uuid[])) invited(user_id)
    WHERE NOT EXISTS (SELECT 1 FROM public.company_members m
      WHERE m.company_id = p_company AND m.user_id = invited.user_id)
  ) THEN
    RAISE EXCEPTION 'invitee_not_member' USING ERRCODE = '23514';
  END IF;

  IF p_meeting IS NULL THEN
    INSERT INTO public.org_alignment_topic_meetings
      (company_id, topic_id, organizer_id, starts_at, location, agenda)
    VALUES (p_company, p_topic, p_actor, p_starts_at, coalesce(p_location, ''), coalesce(p_agenda, ''))
    RETURNING id INTO v_meeting;
  ELSE
    UPDATE public.org_alignment_topic_meetings SET starts_at = p_starts_at,
      location = coalesce(p_location, ''), agenda = coalesce(p_agenda, ''), updated_at = now()
    WHERE id = p_meeting AND company_id = p_company AND topic_id = p_topic AND status = 'announced'
    RETURNING id INTO v_meeting;
    IF v_meeting IS NULL THEN RAISE EXCEPTION 'meeting_unavailable' USING ERRCODE = 'P0002'; END IF;
  END IF;

  DELETE FROM public.org_alignment_topic_meeting_invitees i
  WHERE i.meeting_id = v_meeting AND NOT (i.user_id = ANY(coalesce(p_invitees, '{}'::uuid[])));
  FOREACH v_invitee IN ARRAY coalesce(p_invitees, '{}'::uuid[]) LOOP
    INSERT INTO public.org_alignment_topic_meeting_invitees
      (meeting_id, company_id, user_id, invited_by)
    VALUES (v_meeting, p_company, v_invitee, p_actor)
    ON CONFLICT (meeting_id, user_id) DO NOTHING;
  END LOOP;
  RETURN v_meeting;
END $$;

CREATE FUNCTION public.org_alignment_cancel_topic_meeting(
  p_company uuid, p_actor uuid, p_topic uuid, p_meeting uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.org_alignment_is_topic_editor(p_company, p_actor, p_topic) THEN
    RAISE EXCEPTION 'not_topic_editor' USING ERRCODE = '42501';
  END IF;
  UPDATE public.org_alignment_topic_meetings SET status = 'cancelled', updated_at = now()
  WHERE id = p_meeting AND company_id = p_company AND topic_id = p_topic AND status = 'announced';
  IF NOT FOUND THEN RAISE EXCEPTION 'meeting_unavailable' USING ERRCODE = 'P0002'; END IF;
END $$;

CREATE FUNCTION public.org_alignment_reply_topic_meeting(
  p_company uuid, p_actor uuid, p_meeting uuid, p_response text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_response NOT IN ('accepted', 'declined') THEN
    RAISE EXCEPTION 'invalid_response' USING ERRCODE = '22023';
  END IF;
  UPDATE public.org_alignment_topic_meeting_invitees i
  SET response = p_response, responded_at = now()
  FROM public.org_alignment_topic_meetings m
  WHERE i.meeting_id = p_meeting AND i.company_id = p_company AND i.user_id = p_actor
    AND m.id = i.meeting_id AND m.company_id = p_company AND m.status = 'announced';
  IF NOT FOUND THEN RAISE EXCEPTION 'invitation_unavailable' USING ERRCODE = 'P0002'; END IF;
END $$;

CREATE FUNCTION public.org_alignment_save_meeting_private_notes(
  p_company uuid, p_actor uuid, p_topic uuid, p_meeting uuid, p_notes text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.org_alignment_is_topic_editor(p_company, p_actor, p_topic) THEN
    RAISE EXCEPTION 'not_topic_editor' USING ERRCODE = '42501';
  END IF;
  IF length(coalesce(p_notes, '')) > 50000 OR NOT EXISTS (
    SELECT 1 FROM public.org_alignment_topic_meetings
    WHERE id = p_meeting AND company_id = p_company AND topic_id = p_topic
  ) THEN
    RAISE EXCEPTION 'invalid_notes' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.org_alignment_topic_meeting_private_notes
    (meeting_id, company_id, notes, updated_by, updated_at)
  VALUES (p_meeting, p_company, coalesce(p_notes, ''), p_actor, now())
  ON CONFLICT (meeting_id) DO UPDATE SET notes = excluded.notes,
    updated_by = excluded.updated_by, updated_at = now();
END $$;

CREATE FUNCTION public.org_alignment_save_topic_update(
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
      RAISE EXCEPTION 'update_changed' USING ERRCODE = '40001';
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
    IF v_id IS NULL THEN RAISE EXCEPTION 'update_changed' USING ERRCODE = '40001'; END IF;
  END IF;
  RETURN QUERY SELECT v_id, v_revision, v_status, v_published;
END $$;

CREATE FUNCTION public.org_alignment_close_topic(
  p_company uuid, p_actor uuid, p_topic uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor AND role = 'admin') THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  UPDATE public.org_alignment_shared_topics SET status = 'closed', closed_at = now(),
    closed_by = p_actor, updated_at = now()
  WHERE id = p_topic AND company_id = p_company AND (
    publication_state = 'published' OR (publication_state IS NULL AND visibility = 'company'
      AND status IN ('published', 'in_alignment', 'action_planned', 'reflected', 'reflected_to_strategy', 'closed', 'resolved'))
  )
    AND status <> 'closed';
  IF NOT FOUND THEN RAISE EXCEPTION 'topic_unavailable' USING ERRCODE = 'P0002'; END IF;
END $$;

REVOKE ALL ON FUNCTION public.org_alignment_is_topic_editor(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_assign_topic_owner(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_save_topic_meeting(uuid, uuid, uuid, uuid, timestamptz, text, text, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_cancel_topic_meeting(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_reply_topic_meeting(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_save_meeting_private_notes(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_save_topic_update(uuid, uuid, uuid, uuid, integer, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_close_topic(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.org_alignment_is_topic_editor(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_assign_topic_owner(uuid, uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_save_topic_meeting(uuid, uuid, uuid, uuid, timestamptz, text, text, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_cancel_topic_meeting(uuid, uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_reply_topic_meeting(uuid, uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_save_meeting_private_notes(uuid, uuid, uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_save_topic_update(uuid, uuid, uuid, uuid, integer, text, jsonb, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_close_topic(uuid, uuid, uuid) TO service_role;


NOTIFY pgrst, 'reload schema';
INSERT INTO supabase_migrations.schema_migrations (version, name)
VALUES ('20261205000200', 'org_alignment_room_activity');
DO $post$
DECLARE v_missing integer;
BEGIN
  SELECT count(*) INTO v_missing FROM unnest(ARRAY[
    'org_alignment_topic_owners', 'org_alignment_topic_meetings',
    'org_alignment_topic_meeting_invitees', 'org_alignment_topic_meeting_private_notes',
    'org_alignment_topic_updates'
  ]) AS t(name) WHERE to_regclass('public.' || t.name) IS NULL;
  IF v_missing <> 0 OR (SELECT count(*) FROM information_schema.columns WHERE table_schema='public'
       AND table_name='org_alignment_shared_topics' AND column_name IN ('closed_at','closed_by')) <> 2
     OR (SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version='20261205000200') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='public.org_alignment_topic_meetings'::regclass AND relrowsecurity)
     OR has_function_privilege('anon', 'public.org_alignment_save_topic_meeting(uuid,uuid,uuid,uuid,timestamptz,text,text,uuid[])'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.org_alignment_save_topic_meeting(uuid,uuid,uuid,uuid,timestamptz,text,text,uuid[])'::regprocedure, 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.org_alignment_save_topic_meeting(uuid,uuid,uuid,uuid,timestamptz,text,text,uuid[])'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'postcondition: schema, migration record, RLS, or RPC privileges differ';
  END IF;
END
$post$;
COMMIT;
SELECT version, name FROM supabase_migrations.schema_migrations WHERE version = '20261205000200';

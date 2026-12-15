-- Keep an author's editable alignment draft on their existing case record.
-- The private field is only read through the author's RLS-scoped history query
-- and is never part of an administrator request payload.
BEGIN;

ALTER TABLE public.org_alignment_cases
  ADD COLUMN IF NOT EXISTS private_alignment_draft jsonb;

CREATE OR REPLACE FUNCTION public.org_alignment_save_private_draft(
  p_actor uuid,
  p_company uuid,
  p_case_id uuid,
  p_case jsonb,
  p_draft jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_case_id uuid := p_case_id;
BEGIN
  IF p_actor IS NULL OR (auth.uid() IS NOT NULL AND auth.uid() IS DISTINCT FROM p_actor)
     OR coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.company_members
    WHERE company_id = p_company AND user_id = p_actor
  ) THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = '42501';
  END IF;
  IF p_case IS NULL OR jsonb_typeof(p_case) <> 'object'
     OR coalesce(btrim(p_case->>'situationText'), '') = ''
     OR p_draft IS NULL OR jsonb_typeof(p_draft) <> 'object' THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_each_text(p_draft) AS item(key, value)
    WHERE key NOT IN ('facts', 'criteria', 'evidence', 'agreement') OR length(value) > 10000
  ) OR (SELECT count(*) FROM jsonb_object_keys(p_draft)) <> 4 THEN
    RAISE EXCEPTION 'invalid_draft' USING ERRCODE = '22023';
  END IF;

  IF v_case_id IS NOT NULL THEN
    UPDATE public.org_alignment_cases c
       SET private_alignment_draft = p_draft, updated_at = now()
     WHERE c.id = v_case_id AND c.company_id = p_company
       AND EXISTS (SELECT 1 FROM public.org_alignment_case_owners o
                    WHERE o.case_id = c.id AND o.user_id = p_actor)
       AND c.status = 'generated';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'case_not_found' USING ERRCODE = 'P0002';
    END IF;
    RETURN v_case_id;
  END IF;

  INSERT INTO public.org_alignment_cases (
    company_id, created_by, status, situation_text, my_recognition_text,
    ideal_text, expectation_text, counterparty_type, counterparty_detail,
    visibility_mode, ai_result, private_alignment_draft, updated_at
  ) VALUES (
    p_company, p_actor, 'generated', p_case->>'situationText',
    coalesce(p_case->>'myRecognitionText', ''), coalesce(p_case->>'idealText', ''),
    coalesce(p_case->>'expectationText', ''), coalesce(p_case->>'counterpartyType', 'unknown'),
    p_case->>'counterpartyDetail', 'private', p_case->'aiResult', p_draft, now()
  ) RETURNING id INTO v_case_id;
  RETURN v_case_id;
END;
$$;

REVOKE ALL ON FUNCTION public.org_alignment_save_private_draft(uuid, uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_save_private_draft(uuid, uuid, uuid, jsonb, jsonb) TO service_role;

-- If the member submits a previously saved generated draft, promote that same
-- row to the request instead of creating a duplicate history entry.
CREATE OR REPLACE FUNCTION public.org_alignment_create_request(
  p_actor uuid, p_company uuid, p_case jsonb, p_visibility text,
  p_summary text, p_client_key text, p_requester_name text, p_requester_department text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_summary text := btrim(coalesce(p_summary, ''));
  v_existing_request uuid;
  v_existing_case uuid;
  v_owner uuid;
  v_case uuid;
  v_request uuid;
  v_saved_case uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = p_company AND user_id = p_actor) THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = '42501';
  END IF;
  IF p_visibility NOT IN ('anonymous', 'named') THEN
    RAISE EXCEPTION 'invalid_visibility' USING ERRCODE = '22023';
  END IF;
  IF p_visibility = 'named' AND char_length(btrim(coalesce(p_requester_name, ''))) = 0 THEN
    RAISE EXCEPTION 'requester_name_required' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_summary) = 0 OR char_length(v_summary) > 2000
     OR p_case IS NULL OR coalesce(btrim(p_case->>'situationText'), '') = '' THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;

  IF p_client_key IS NOT NULL THEN
    SELECT r.id, r.case_id INTO v_existing_request, v_existing_case
    FROM public.org_alignment_requests r WHERE r.client_request_key = p_client_key;
    IF v_existing_request IS NOT NULL THEN
      SELECT coalesce(r.requested_by, q.user_id) INTO v_owner
      FROM public.org_alignment_requests r
      LEFT JOIN public.org_alignment_request_requesters q ON q.request_id = r.id
      WHERE r.id = v_existing_request;
      IF v_owner IS DISTINCT FROM p_actor THEN RAISE EXCEPTION 'not_requester' USING ERRCODE = '42501'; END IF;
      RETURN jsonb_build_object('requestId', v_existing_request, 'caseId', v_existing_case, 'duplicate', true);
    END IF;
  END IF;

  v_saved_case := CASE WHEN coalesce(p_case->>'savedCaseId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN (p_case->>'savedCaseId')::uuid ELSE NULL END;
  IF v_saved_case IS NOT NULL THEN
    UPDATE public.org_alignment_cases c SET
      status = 'alignment_requested', visibility_mode = p_visibility,
      ai_result = p_case->'aiResult', requested_at = now(), updated_at = now()
    WHERE c.id = v_saved_case AND c.company_id = p_company AND c.status = 'generated'
      AND EXISTS (SELECT 1 FROM public.org_alignment_case_owners o WHERE o.case_id = c.id AND o.user_id = p_actor);
    IF NOT FOUND THEN RAISE EXCEPTION 'case_not_found' USING ERRCODE = 'P0002'; END IF;
    v_case := v_saved_case;
  ELSE
    INSERT INTO public.org_alignment_cases (
      company_id, created_by, status, situation_text, my_recognition_text, ideal_text, expectation_text,
      counterparty_type, counterparty_detail, visibility_mode, ai_result, requested_at, updated_at
    ) VALUES (
      p_company, p_actor, 'alignment_requested', p_case->>'situationText', p_case->>'myRecognitionText',
      p_case->>'idealText', p_case->>'expectationText', coalesce(p_case->>'counterpartyType', 'unknown'),
      p_case->>'counterpartyDetail', p_visibility, p_case->'aiResult', now(), now()
    ) RETURNING id INTO v_case;
  END IF;

  INSERT INTO public.org_alignment_requests (
    company_id, case_id, requested_by, submitted_summary, client_request_key,
    requester_display_name, requester_department
  ) VALUES (
    p_company, v_case, p_actor, v_summary, p_client_key,
    CASE WHEN p_visibility = 'named' THEN btrim(coalesce(p_requester_name, '')) ELSE NULL END,
    CASE WHEN p_visibility = 'named' THEN nullif(btrim(p_requester_department), '') ELSE NULL END
  ) RETURNING id INTO v_request;
  RETURN jsonb_build_object('requestId', v_request, 'caseId', v_case, 'duplicate', false);
END;
$$;

REVOKE ALL ON FUNCTION public.org_alignment_create_request(uuid, uuid, jsonb, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_create_request(uuid, uuid, jsonb, text, text, text, text, text) TO service_role;

COMMIT;

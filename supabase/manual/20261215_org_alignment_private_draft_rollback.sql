-- 切り戻し。私的な下書きが1件でも残っていれば中止する（下書きは本人の記録のため、消す場合は別承認）。
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.org_alignment_cases WHERE private_alignment_draft IS NOT NULL OR visibility_mode = 'private') THEN
    RAISE EXCEPTION 'private alignment drafts exist; rollback refused';
  END IF;
END
$$;

DROP TRIGGER IF EXISTS org_alignment_cases_private_draft_guard ON public.org_alignment_cases;
DROP FUNCTION IF EXISTS public.org_alignment_cases_private_draft_guard();
ALTER TABLE public.org_alignment_cases DROP CONSTRAINT IF EXISTS org_alignment_cases_private_status_check;
ALTER TABLE public.org_alignment_cases DROP CONSTRAINT IF EXISTS org_alignment_cases_visibility_mode_check;
ALTER TABLE public.org_alignment_cases ADD CONSTRAINT org_alignment_cases_visibility_mode_check
  CHECK (visibility_mode = ANY (ARRAY['anonymous'::text, 'manager_only'::text, 'named'::text]));
DROP FUNCTION IF EXISTS public.org_alignment_save_private_draft(uuid, uuid, uuid, jsonb, jsonb);
ALTER TABLE public.org_alignment_cases DROP COLUMN IF EXISTS private_alignment_draft;
CREATE OR REPLACE FUNCTION public.org_alignment_create_request(
  p_actor uuid,
  p_company uuid,
  p_case jsonb,
  p_visibility text,
  p_summary text,
  p_client_key text,
  p_requester_name text,
  p_requester_department text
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
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.company_members cm WHERE cm.company_id = p_company AND cm.user_id = p_actor
  ) THEN
    RAISE EXCEPTION 'not_a_member' USING ERRCODE = '42501';
  END IF;
  IF p_visibility NOT IN ('anonymous', 'named') THEN
    RAISE EXCEPTION 'invalid_visibility' USING ERRCODE = '22023';
  END IF;
  IF p_visibility = 'named' AND char_length(btrim(coalesce(p_requester_name, ''))) = 0 THEN
    RAISE EXCEPTION 'requester_name_required' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_summary) = 0 OR char_length(v_summary) > 2000 THEN
    RAISE EXCEPTION 'invalid_summary' USING ERRCODE = '22023';
  END IF;
  IF p_case IS NULL OR coalesce(btrim(p_case->>'situationText'), '') = '' THEN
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
      IF v_owner IS DISTINCT FROM p_actor THEN
        RAISE EXCEPTION 'not_requester' USING ERRCODE = '42501';
      END IF;
      RETURN jsonb_build_object('requestId', v_existing_request, 'caseId', v_existing_case, 'duplicate', true);
    END IF;
  END IF;

  INSERT INTO public.org_alignment_cases (
    company_id, created_by, status, situation_text, my_recognition_text, ideal_text, expectation_text,
    counterparty_type, counterparty_detail, visibility_mode, ai_result, requested_at, updated_at
  ) VALUES (
    p_company, p_actor, 'alignment_requested',
    p_case->>'situationText', p_case->>'myRecognitionText', p_case->>'idealText', p_case->>'expectationText',
    coalesce(p_case->>'counterpartyType', 'unknown'), p_case->>'counterpartyDetail',
    p_visibility, p_case->'aiResult', now(), now()
  )
  RETURNING id INTO v_case;

  INSERT INTO public.org_alignment_requests (company_id, case_id, requested_by, submitted_summary, client_request_key, requester_display_name, requester_department)
  VALUES (
    p_company, v_case, p_actor, v_summary, p_client_key,
    CASE WHEN p_visibility = 'named' THEN btrim(coalesce(p_requester_name, '')) ELSE NULL END,
    CASE WHEN p_visibility = 'named' THEN nullif(btrim(p_requester_department), '') ELSE NULL END
  )
  RETURNING id INTO v_request;

  RETURN jsonb_build_object('requestId', v_request, 'caseId', v_case, 'duplicate', false);
END;
$$;

COMMIT;

BEGIN;

CREATE TABLE IF NOT EXISTS public.company_knowledge_save_requests (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  item_id uuid NOT NULL REFERENCES public.company_knowledge_items(id) ON DELETE CASCADE,
  content_version integer NOT NULL,
  payload_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, request_id)
);
ALTER TABLE public.company_knowledge_save_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_knowledge_save_requests FROM PUBLIC, anon, authenticated, service_role;

-- One transaction: the draft save and its parse-coverage record succeed together or not at all.
-- A retry with the same request id returns the already-saved item instead of creating another draft.
CREATE OR REPLACE FUNCTION public.save_company_knowledge_draft_with_coverage(
  p_actor_id uuid, p_company_id uuid, p_item_id uuid, p_expected_content_version integer,
  p_item jsonb, p_chunks jsonb, p_mark_chunks_reviewed boolean,
  p_parse_status text, p_parse_warnings text[], p_request_id uuid
)
RETURNS TABLE(item_id uuid, content_version integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  replayed record;
  saved record;
  request_hash text;
BEGIN
  request_hash := md5(COALESCE(p_item::text, '') || '|' || COALESCE(p_chunks::text, '') || '|' || COALESCE(p_parse_status, '') || '|' || COALESCE(array_to_string(p_parse_warnings, E''), ''));
  IF p_request_id IS NOT NULL THEN
    SELECT r.item_id, r.content_version, r.payload_hash INTO replayed
    FROM public.company_knowledge_save_requests r
    WHERE r.company_id = p_company_id AND r.request_id = p_request_id;
    IF FOUND THEN
      IF replayed.payload_hash IS DISTINCT FROM request_hash THEN
        RAISE EXCEPTION 'company_knowledge_request_mismatch' USING ERRCODE = 'PT409';
      END IF;
      RETURN QUERY SELECT replayed.item_id, replayed.content_version;
      RETURN;
    END IF;
  END IF;

  FOR saved IN
    SELECT s.item_id AS saved_item_id, s.content_version AS saved_content_version
    FROM public.save_company_knowledge_draft_with_chunks(p_actor_id, p_company_id, p_item_id, p_expected_content_version, p_item, p_chunks, p_mark_chunks_reviewed) s
  LOOP
    PERFORM public.set_company_knowledge_parse_coverage(p_actor_id, p_company_id, saved.saved_item_id, p_parse_status, p_parse_warnings);
    IF p_request_id IS NOT NULL THEN
      INSERT INTO public.company_knowledge_save_requests (company_id, request_id, actor_user_id, item_id, content_version, payload_hash)
      VALUES (p_company_id, p_request_id, p_actor_id, saved.saved_item_id, saved.saved_content_version, request_hash);
    END IF;
    RETURN QUERY SELECT saved.saved_item_id, saved.saved_content_version;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.save_company_knowledge_draft_with_coverage(uuid,uuid,uuid,integer,jsonb,jsonb,boolean,text,text[],uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_company_knowledge_draft_with_coverage(uuid,uuid,uuid,integer,jsonb,jsonb,boolean,text,text[],uuid) TO service_role;

COMMIT;

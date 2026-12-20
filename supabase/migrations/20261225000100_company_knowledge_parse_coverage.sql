BEGIN;

ALTER TABLE public.company_knowledge_items
  ADD COLUMN IF NOT EXISTS parse_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS parse_warnings text[] NOT NULL DEFAULT '{}';

ALTER TABLE public.company_knowledge_items
  DROP CONSTRAINT IF EXISTS company_knowledge_parse_status_check;
ALTER TABLE public.company_knowledge_items
  ADD CONSTRAINT company_knowledge_parse_status_check
  CHECK (parse_status IN ('unknown', 'complete', 'partial'));

COMMENT ON COLUMN public.company_knowledge_items.parse_status IS
  'Document extraction coverage; unknown means legacy record has no persisted extraction coverage evidence.';
COMMENT ON COLUMN public.company_knowledge_items.parse_warnings IS
  'Safe, non-content warnings describing pages or text omitted during source parsing.';

CREATE OR REPLACE FUNCTION public.set_company_knowledge_parse_coverage(
  p_actor_id uuid,
  p_company_id uuid,
  p_item_id uuid,
  p_parse_status text,
  p_parse_warnings text[] DEFAULT '{}'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  member_role text;
BEGIN
  SELECT role INTO member_role
  FROM public.company_members
  WHERE company_id = p_company_id AND user_id = p_actor_id;
  IF member_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'company_knowledge_admin_required' USING ERRCODE = '42501';
  END IF;
  IF p_parse_status NOT IN ('complete', 'partial') OR cardinality(COALESCE(p_parse_warnings, '{}')) > 50 THEN
    RAISE EXCEPTION 'invalid_company_knowledge_parse_coverage' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(COALESCE(p_parse_warnings, '{}')) AS warning
    WHERE char_length(warning) NOT BETWEEN 1 AND 300
  ) THEN
    RAISE EXCEPTION 'invalid_company_knowledge_parse_coverage' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.company_knowledge_write', 'rpc', true);
  UPDATE public.company_knowledge_items
  SET parse_status = p_parse_status, parse_warnings = COALESCE(p_parse_warnings, '{}')
  WHERE id = p_item_id AND company_id = p_company_id AND approval_status = 'draft';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'company_knowledge_draft_not_found' USING ERRCODE = 'P0002';
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.set_company_knowledge_parse_coverage(uuid,uuid,uuid,text,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_company_knowledge_parse_coverage(uuid,uuid,uuid,text,text[]) TO service_role;

COMMIT;

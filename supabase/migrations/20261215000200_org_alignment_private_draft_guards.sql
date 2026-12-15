-- 本人用の下書き（visibility_mode = 'private'）を許可し、依頼前の下書きだけに限る。
-- 私的な下書きの書き換えは service_role（保存API の RPC）だけに許す。
BEGIN;

ALTER TABLE public.org_alignment_cases DROP CONSTRAINT IF EXISTS org_alignment_cases_visibility_mode_check;
ALTER TABLE public.org_alignment_cases ADD CONSTRAINT org_alignment_cases_visibility_mode_check
  CHECK (visibility_mode = ANY (ARRAY['anonymous'::text, 'manager_only'::text, 'named'::text, 'private'::text]));

ALTER TABLE public.org_alignment_cases DROP CONSTRAINT IF EXISTS org_alignment_cases_private_status_check;
ALTER TABLE public.org_alignment_cases ADD CONSTRAINT org_alignment_cases_private_status_check
  CHECK (visibility_mode <> 'private' OR status = 'generated');

CREATE OR REPLACE FUNCTION public.org_alignment_cases_private_draft_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.private_alignment_draft IS NOT DISTINCT FROM OLD.private_alignment_draft THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.private_alignment_draft IS NULL THEN
    RETURN NEW;
  END IF;
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'private_alignment_draft can only be written by the save API' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.org_alignment_cases_private_draft_guard() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS org_alignment_cases_private_draft_guard ON public.org_alignment_cases;
CREATE TRIGGER org_alignment_cases_private_draft_guard
  BEFORE INSERT OR UPDATE ON public.org_alignment_cases
  FOR EACH ROW EXECUTE FUNCTION public.org_alignment_cases_private_draft_guard();

COMMIT;

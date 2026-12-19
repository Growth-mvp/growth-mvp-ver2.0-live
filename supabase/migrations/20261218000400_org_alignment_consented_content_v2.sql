BEGIN;

-- Keep the already-deployed consent table migration immutable. Extend its schema
-- in a new migration so existing consent rows remain usable and auditable.
ALTER TABLE public.org_alignment_consented_ai_knowledge
  ADD COLUMN IF NOT EXISTS source_case_id uuid REFERENCES public.org_alignment_cases(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS structured_content jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS content_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS confirmed_content text;

CREATE UNIQUE INDEX IF NOT EXISTS org_alignment_consented_source_case_uidx
  ON public.org_alignment_consented_ai_knowledge (source_case_id)
  WHERE source_case_id IS NOT NULL;

UPDATE public.org_alignment_consented_ai_knowledge
   SET confirmed_content = left(title || E'\n' || summary, 4000)
 WHERE confirmed_content IS NULL;

ALTER TABLE public.org_alignment_consented_ai_knowledge
  ALTER COLUMN confirmed_content SET NOT NULL;

ALTER TABLE public.org_alignment_consented_ai_knowledge
  ADD CONSTRAINT org_alignment_consented_structured_content_object_check
    CHECK (jsonb_typeof(structured_content) = 'object'),
  ADD CONSTRAINT org_alignment_consented_content_version_check
    CHECK (content_version > 0),
  ADD CONSTRAINT org_alignment_consented_confirmed_content_length_check
    CHECK (char_length(btrim(confirmed_content)) BETWEEN 1 AND 4000);

COMMENT ON COLUMN public.org_alignment_consented_ai_knowledge.source_case_id IS
  'Optional for legacy summaries. New shared entries link to the private case owner only for duplicate prevention and cascade deletion; it is never included in RAG documents or model prompts.';
COMMENT ON COLUMN public.org_alignment_consented_ai_knowledge.structured_content IS
  'Owner-confirmed shared fields that distinguish employee opinions, owner-reported events, AI interpretation, and unverified hypotheses. Does not contain private case source fields.';
COMMENT ON COLUMN public.org_alignment_consented_ai_knowledge.confirmed_content IS
  'Exact title and summary confirmed by the owner for this content_version; edits reset consent and approval.';

COMMIT;

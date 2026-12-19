BEGIN;

-- The four existing knowledge kinds remain valid; two additive categories let
-- imports distinguish internal rules from material that needs classification.
ALTER TABLE public.company_knowledge_items
  DROP CONSTRAINT IF EXISTS company_knowledge_items_kind_check;
ALTER TABLE public.company_knowledge_items
  ADD CONSTRAINT company_knowledge_items_kind_check CHECK (kind IN (
    'official_policy', 'evaluation_criteria', 'survey_summary', 'organization_assessment_summary',
    'internal_regulation', 'other_internal_material'
  ));

-- Store reviewed, structured chunks separately from summaries. Originals and
-- pre-approval parse results are never written to this table.
CREATE TABLE public.company_knowledge_item_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES public.company_knowledge_items(id) ON DELETE CASCADE,
  chunk_no integer NOT NULL CHECK (chunk_no >= 0),
  heading text NOT NULL CHECK (char_length(heading) BETWEEN 1 AND 200),
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 4000),
  source_ref text NOT NULL DEFAULT '' CHECK (char_length(source_ref) <= 160),
  search_tokens text[] NOT NULL DEFAULT ARRAY[]::text[],
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, chunk_no)
);

CREATE INDEX company_knowledge_chunks_company_item_idx
  ON public.company_knowledge_item_chunks (company_id, item_id, chunk_no);
CREATE INDEX company_knowledge_chunks_item_id_idx
  ON public.company_knowledge_item_chunks (item_id);
CREATE INDEX company_knowledge_chunks_tokens_gin_idx
  ON public.company_knowledge_item_chunks USING gin (search_tokens);

CREATE FUNCTION public.populate_company_knowledge_chunk_tokens()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  source_text text;
BEGIN
  source_text := lower(COALESCE(NEW.heading, '') || ' ' || COALESCE(NEW.content, ''));
  WITH matches AS (
    SELECT capture[1] AS phrase
    FROM regexp_matches(source_text, '([a-z0-9_]+|[ぁ-んァ-ヶ一-龠々ー]+)', 'g') AS capture
  ), tokens AS (
    SELECT phrase AS token FROM matches WHERE phrase ~ '^[a-z0-9_]+'
    UNION ALL
    SELECT substring(phrase FROM series.pos FOR 2) FROM matches
      CROSS JOIN LATERAL generate_series(1, char_length(phrase) - 1) AS series(pos)
      WHERE phrase !~ '^[a-z0-9_]+'
    UNION ALL
    SELECT substring(phrase FROM series.pos FOR 3) FROM matches
      CROSS JOIN LATERAL generate_series(1, char_length(phrase) - 2) AS series(pos)
      WHERE phrase !~ '^[a-z0-9_]+'
  )
  SELECT COALESCE(array_agg(DISTINCT token), ARRAY[]::text[])
    INTO NEW.search_tokens FROM tokens WHERE char_length(token) >= 2;
  RETURN NEW;
END $$;
CREATE TRIGGER company_knowledge_chunk_tokens_before_write
  BEFORE INSERT OR UPDATE OF heading, content ON public.company_knowledge_item_chunks
  FOR EACH ROW EXECUTE FUNCTION public.populate_company_knowledge_chunk_tokens();
REVOKE ALL ON FUNCTION public.populate_company_knowledge_chunk_tokens() FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE public.company_knowledge_item_chunks IS
  '管理者が確認した会社ナレッジ本文の意味単位。資料原本・自由記述原文は保存しない。親ナレッジの承認・期限・対象条件を検索時に必ず照合する。';
ALTER TABLE public.company_knowledge_item_chunks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_knowledge_item_chunks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_knowledge_item_chunks TO service_role;

CREATE OR REPLACE FUNCTION public.search_company_knowledge_chunks(
  p_company_id uuid,
  p_member_role text,
  p_job_title text,
  p_grade_label text,
  p_target_verified boolean,
  p_tokens text[],
  p_limit integer DEFAULT 100
)
RETURNS TABLE (
  item_id uuid, kind text, title text, source_label text, version_no integer,
  effective_from date, effective_until date, expires_at timestamptz,
  target_job_titles text[], target_grades text[], chunk_id uuid,
  heading text, content text, source_ref text, survey_name text,
  survey_period_from date, survey_period_until date, target_population text,
  population_count integer, response_count integer, usage_scope text, match_score integer
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH eligible AS (
    SELECT item.*,
      row_number() OVER (PARTITION BY item.topic_key ORDER BY item.version_no DESC, item.effective_from DESC, item.id DESC) AS version_rank
    FROM public.company_knowledge_items item
    WHERE item.company_id = p_company_id
      AND item.approval_status = 'approved'
      AND item.approved_at IS NOT NULL AND item.revoked_at IS NULL
      AND now() < item.expires_at
      AND current_date >= item.effective_from
      AND (item.effective_until IS NULL OR current_date <= item.effective_until)
      AND p_member_role = ANY(item.audience_roles)
      AND (cardinality(item.target_job_titles) = 0 OR (
        p_target_verified AND p_job_title IS NOT NULL
        AND lower(btrim(p_job_title)) = ANY(ARRAY(SELECT lower(btrim(x)) FROM unnest(item.target_job_titles) AS x))
      ))
      AND (cardinality(item.target_grades) = 0 OR (
        p_target_verified AND p_grade_label IS NOT NULL
        AND lower(btrim(p_grade_label)) = ANY(ARRAY(SELECT lower(btrim(x)) FROM unnest(item.target_grades) AS x))
      ))
  ), tokens AS (
    SELECT DISTINCT lower(token) AS token FROM unnest(COALESCE(p_tokens, ARRAY[]::text[])) AS token
    WHERE char_length(token) >= 2 AND char_length(token) <= 32
  ), scored AS (
    SELECT item.id AS item_id, item.kind, item.title, item.source_label, item.version_no,
      item.effective_from, item.effective_until, item.expires_at,
      item.target_job_titles, item.target_grades, chunk.id AS chunk_id,
      chunk.heading, chunk.content, chunk.source_ref, item.survey_name,
      item.survey_period_from, item.survey_period_until, item.target_population,
      item.population_count, item.response_count, item.usage_scope,
      (SELECT count(*)::integer FROM tokens token WHERE token.token = ANY(chunk.search_tokens)) AS match_score
    FROM eligible item
    JOIN public.company_knowledge_item_chunks chunk
      ON chunk.item_id = item.id AND chunk.company_id = p_company_id
    WHERE item.version_rank = 1
      AND chunk.search_tokens && COALESCE(p_tokens, ARRAY[]::text[])
  )
  SELECT * FROM scored
  ORDER BY match_score DESC, version_no DESC, effective_from DESC, chunk_id
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
$$;
REVOKE ALL ON FUNCTION public.search_company_knowledge_chunks(uuid, text, text, text, boolean, text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_company_knowledge_chunks(uuid, text, text, text, boolean, text[], integer) TO service_role;

COMMIT;

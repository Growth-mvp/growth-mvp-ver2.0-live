-- 本番適用SQL（会社ナレッジ 社内資料取込・承認済みチャンク検索 / survey_metrics 権限制限）。
-- 対象: 20261219000100_company_knowledge_chunks.sql と 20261220000100_company_knowledge_survey_metrics.sql の 2 本。
-- 承認後に backup-prod.ps1 -Mode Apply で、承認済みの SHA-256 と一致する場合のみ実行する。
-- 全体を 1 トランザクションで適用する（途中で失敗したら全て取り消される）。
-- 適用前に 20261218000100 が適用済みで、新規 2 本が未適用であることを確認する（下の precondition）。
begin;

DO $precondition$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NULL THEN
    RAISE EXCEPTION 'precondition: schema_migrations が無い';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261218000100') THEN
    RAISE EXCEPTION 'precondition: 20261218000100 が未適用';
  END IF;
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version IN ('20261219000100', '20261220000100')) THEN
    RAISE EXCEPTION 'precondition: 新規 migration の一部が適用済み';
  END IF;
  IF to_regclass('public.company_knowledge_item_chunks') IS NOT NULL THEN
    RAISE EXCEPTION 'precondition: chunks テーブルが既に存在';
  END IF;
END
$precondition$;

-- ===== 20261219000100_company_knowledge_chunks.sql =====
-- The four existing knowledge kinds remain valid; two additive categories let
-- imports distinguish internal rules from material that needs classification.
ALTER TABLE public.company_knowledge_items
  DROP CONSTRAINT IF EXISTS company_knowledge_items_kind_check;
ALTER TABLE public.company_knowledge_items
  ADD CONSTRAINT company_knowledge_items_kind_check CHECK (kind IN (
    'official_policy', 'evaluation_criteria', 'survey_summary', 'organization_assessment_summary',
    'internal_regulation', 'other_internal_material'
  ));
ALTER TABLE public.company_knowledge_items
  ADD COLUMN content_version integer NOT NULL DEFAULT 1 CHECK (content_version > 0);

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
  reviewed boolean NOT NULL DEFAULT false,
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

CREATE FUNCTION public.guard_company_knowledge_content_write()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  changed boolean;
BEGIN
  changed := NEW.topic_key IS DISTINCT FROM OLD.topic_key OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.title IS DISTINCT FROM OLD.title OR NEW.summary IS DISTINCT FROM OLD.summary
    OR NEW.version_no IS DISTINCT FROM OLD.version_no OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.effective_until IS DISTINCT FROM OLD.effective_until OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.source_label IS DISTINCT FROM OLD.source_label OR NEW.audience_roles IS DISTINCT FROM OLD.audience_roles
    OR NEW.target_job_titles IS DISTINCT FROM OLD.target_job_titles OR NEW.target_grades IS DISTINCT FROM OLD.target_grades
    OR NEW.survey_questions IS DISTINCT FROM OLD.survey_questions OR NEW.survey_name IS DISTINCT FROM OLD.survey_name
    OR NEW.survey_period_from IS DISTINCT FROM OLD.survey_period_from OR NEW.survey_period_until IS DISTINCT FROM OLD.survey_period_until
    OR NEW.target_population IS DISTINCT FROM OLD.target_population OR NEW.population_count IS DISTINCT FROM OLD.population_count
    OR NEW.response_count IS DISTINCT FROM OLD.response_count OR NEW.usage_scope IS DISTINCT FROM OLD.usage_scope;
  IF changed AND (OLD.approval_status = 'approved' OR current_setting('app.company_knowledge_write', true) IS DISTINCT FROM 'rpc') THEN
    RAISE EXCEPTION 'company_knowledge_content_requires_atomic_draft_rpc' USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER company_knowledge_content_write_guard
  BEFORE UPDATE ON public.company_knowledge_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_company_knowledge_content_write();
REVOKE ALL ON FUNCTION public.guard_company_knowledge_content_write() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.save_company_knowledge_draft_with_chunks(
  p_actor_id uuid, p_company_id uuid, p_item_id uuid, p_expected_content_version integer,
  p_item jsonb, p_chunks jsonb, p_mark_chunks_reviewed boolean
)
RETURNS TABLE(item_id uuid, content_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  draft public.company_knowledge_items%ROWTYPE;
  saved_id uuid;
  saved_version integer;
  entry jsonb;
  idx integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = p_company_id AND m.user_id = p_actor_id AND m.role = 'admin') THEN
    RAISE EXCEPTION 'company_knowledge_admin_required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(COALESCE(p_chunks, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'invalid_company_knowledge_chunks' USING ERRCODE = '22023';
  END IF;
  draft := jsonb_populate_record(NULL::public.company_knowledge_items, p_item);
  PERFORM set_config('app.company_knowledge_write', 'rpc', true);
  IF p_item_id IS NULL THEN
    IF p_expected_content_version IS NOT NULL THEN
      RAISE EXCEPTION 'company_knowledge_content_version_conflict' USING ERRCODE = 'PT409';
    END IF;
    INSERT INTO public.company_knowledge_items (
      company_id, topic_key, kind, title, summary, version_no, effective_from, effective_until, expires_at,
      source_label, audience_roles, target_job_titles, target_grades, survey_name, survey_period_from,
      survey_period_until, survey_questions, target_population, population_count, response_count, usage_scope,
      approval_status, created_by
    ) VALUES (
      p_company_id, draft.topic_key, draft.kind, draft.title, draft.summary, draft.version_no, draft.effective_from,
      draft.effective_until, draft.expires_at, draft.source_label, draft.audience_roles, draft.target_job_titles,
      draft.target_grades, draft.survey_name, draft.survey_period_from, draft.survey_period_until,
      draft.survey_questions, draft.target_population, draft.population_count, draft.response_count,
      draft.usage_scope, 'draft', p_actor_id
    ) RETURNING id, public.company_knowledge_items.content_version INTO saved_id, saved_version;
  ELSE
    UPDATE public.company_knowledge_items item SET
      topic_key = draft.topic_key, kind = draft.kind, title = draft.title, summary = draft.summary,
      version_no = draft.version_no, effective_from = draft.effective_from, effective_until = draft.effective_until,
      expires_at = draft.expires_at, source_label = draft.source_label, audience_roles = draft.audience_roles,
      target_job_titles = draft.target_job_titles, target_grades = draft.target_grades, survey_name = draft.survey_name,
      survey_period_from = draft.survey_period_from, survey_period_until = draft.survey_period_until,
      survey_questions = draft.survey_questions, target_population = draft.target_population,
      population_count = draft.population_count, response_count = draft.response_count, usage_scope = draft.usage_scope,
      content_version = item.content_version + 1, updated_at = now()
    WHERE item.id = p_item_id AND item.company_id = p_company_id AND item.approval_status = 'draft'
      AND item.content_version = p_expected_content_version
    RETURNING item.id, item.content_version INTO saved_id, saved_version;
    IF saved_id IS NULL THEN
      RAISE EXCEPTION 'company_knowledge_content_version_conflict' USING ERRCODE = 'PT409';
    END IF;
    DELETE FROM public.company_knowledge_item_chunks AS existing_chunk WHERE existing_chunk.item_id = saved_id AND existing_chunk.company_id = p_company_id;
  END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(COALESCE(p_chunks, '[]'::jsonb)) AS value LOOP
    INSERT INTO public.company_knowledge_item_chunks(company_id, item_id, chunk_no, heading, content, source_ref, reviewed)
    VALUES (p_company_id, saved_id, idx, entry->>'heading', entry->>'content', COALESCE(entry->>'sourceRef',''), p_mark_chunks_reviewed);
    idx := idx + 1;
  END LOOP;
  RETURN QUERY SELECT saved_id, saved_version;
END $$;
REVOKE ALL ON FUNCTION public.save_company_knowledge_draft_with_chunks(uuid,uuid,uuid,integer,jsonb,jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_company_knowledge_draft_with_chunks(uuid,uuid,uuid,integer,jsonb,jsonb,boolean) TO service_role;

CREATE FUNCTION public.approve_company_knowledge_item(
  p_actor_id uuid, p_company_id uuid, p_item_id uuid, p_expected_content_version integer
)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  current_version integer;
  draft_expires_at timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = p_company_id AND m.user_id = p_actor_id AND m.role = 'admin') THEN
    RAISE EXCEPTION 'company_knowledge_admin_required' USING ERRCODE = '42501';
  END IF;
  SELECT item.content_version, item.expires_at INTO current_version, draft_expires_at
    FROM public.company_knowledge_items item
    WHERE item.id = p_item_id AND item.company_id = p_company_id AND item.approval_status = 'draft' FOR UPDATE;
  IF current_version IS NULL OR current_version <> p_expected_content_version OR draft_expires_at <= now() THEN
    RAISE EXCEPTION 'company_knowledge_approval_conflict' USING ERRCODE = 'PT409';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_knowledge_item_chunks c WHERE c.item_id = p_item_id AND c.company_id = p_company_id AND NOT c.reviewed) THEN
    RAISE EXCEPTION 'company_knowledge_unreviewed_chunks' USING ERRCODE = 'PT409';
  END IF;
  UPDATE public.company_knowledge_items SET approval_status = 'approved', approved_by = p_actor_id, approved_at = now()
    WHERE id = p_item_id AND company_id = p_company_id AND approval_status = 'draft' AND content_version = p_expected_content_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'company_knowledge_approval_conflict' USING ERRCODE = 'PT409'; END IF;
  RETURN p_expected_content_version;
END $$;
REVOKE ALL ON FUNCTION public.approve_company_knowledge_item(uuid,uuid,uuid,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_company_knowledge_item(uuid,uuid,uuid,integer) TO service_role;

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
      AND chunk.reviewed
      AND chunk.search_tokens && COALESCE(p_tokens, ARRAY[]::text[])
  )
  SELECT * FROM scored
  ORDER BY match_score DESC, version_no DESC, effective_from DESC, chunk_id
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
$$;
REVOKE ALL ON FUNCTION public.search_company_knowledge_chunks(uuid, text, text, text, boolean, text[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_company_knowledge_chunks(uuid, text, text, text, boolean, text[], integer) TO service_role;

-- ===== 20261220000100_company_knowledge_survey_metrics.sql =====
-- 構造化保存は集計値・設問・管理者が一般化した論点だけを含み、回答原文を含めない。
ALTER TABLE public.company_knowledge_items ADD COLUMN survey_metrics jsonb;
COMMENT ON COLUMN public.company_knowledge_items.survey_metrics IS
  '個人回答原文を含まないアンケート集計の再編集用構造化データ。閲覧は会社ナレッジ管理者APIに限定。';

-- テーブル全体の SELECT を取り消し、survey_metrics を除く列だけを authenticated に許可する。
-- 行単位の RLS では列を隠せないため、会社メンバーの直接取得を DB 権限で遮断する。
REVOKE SELECT ON public.company_knowledge_items FROM authenticated;
GRANT SELECT (
  id, company_id, topic_key, kind, title, summary, version_no, effective_from, effective_until, expires_at,
  source_label, audience_roles, target_job_titles, target_grades, survey_name, survey_period_from,
  survey_period_until, survey_questions, target_population, population_count, response_count, usage_scope,
  approval_status, created_by, created_at, updated_at, approved_by, approved_at, revoked_by, revoked_at, content_version
) ON public.company_knowledge_items TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_company_knowledge_content_write()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE changed boolean;
BEGIN
  changed := NEW.topic_key IS DISTINCT FROM OLD.topic_key OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.title IS DISTINCT FROM OLD.title OR NEW.summary IS DISTINCT FROM OLD.summary
    OR NEW.version_no IS DISTINCT FROM OLD.version_no OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
    OR NEW.effective_until IS DISTINCT FROM OLD.effective_until OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.source_label IS DISTINCT FROM OLD.source_label OR NEW.audience_roles IS DISTINCT FROM OLD.audience_roles
    OR NEW.target_job_titles IS DISTINCT FROM OLD.target_job_titles OR NEW.target_grades IS DISTINCT FROM OLD.target_grades
    OR NEW.survey_questions IS DISTINCT FROM OLD.survey_questions OR NEW.survey_name IS DISTINCT FROM OLD.survey_name
    OR NEW.survey_period_from IS DISTINCT FROM OLD.survey_period_from OR NEW.survey_period_until IS DISTINCT FROM OLD.survey_period_until
    OR NEW.target_population IS DISTINCT FROM OLD.target_population OR NEW.population_count IS DISTINCT FROM OLD.population_count
    OR NEW.response_count IS DISTINCT FROM OLD.response_count OR NEW.usage_scope IS DISTINCT FROM OLD.usage_scope
    OR NEW.survey_metrics IS DISTINCT FROM OLD.survey_metrics;
  IF changed AND (OLD.approval_status = 'approved' OR current_setting('app.company_knowledge_write', true) IS DISTINCT FROM 'rpc') THEN
    RAISE EXCEPTION 'company_knowledge_content_requires_atomic_draft_rpc' USING ERRCODE = 'PT409';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.save_company_knowledge_draft_with_chunks(
  p_actor_id uuid, p_company_id uuid, p_item_id uuid, p_expected_content_version integer,
  p_item jsonb, p_chunks jsonb, p_mark_chunks_reviewed boolean
)
RETURNS TABLE(item_id uuid, content_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE draft public.company_knowledge_items%ROWTYPE; saved_id uuid; saved_version integer; entry jsonb; idx integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = p_company_id AND m.user_id = p_actor_id AND m.role = 'admin') THEN
    RAISE EXCEPTION 'company_knowledge_admin_required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(COALESCE(p_chunks, '[]'::jsonb)) <> 'array' OR jsonb_array_length(COALESCE(p_chunks, '[]'::jsonb)) > 100 THEN
    RAISE EXCEPTION 'invalid_company_knowledge_chunks' USING ERRCODE = '22023';
  END IF;
  draft := jsonb_populate_record(NULL::public.company_knowledge_items, p_item);
  PERFORM set_config('app.company_knowledge_write', 'rpc', true);
  IF p_item_id IS NULL THEN
    IF p_expected_content_version IS NOT NULL THEN RAISE EXCEPTION 'company_knowledge_content_version_conflict' USING ERRCODE = 'PT409'; END IF;
    INSERT INTO public.company_knowledge_items (
      company_id, topic_key, kind, title, summary, version_no, effective_from, effective_until, expires_at,
      source_label, audience_roles, target_job_titles, target_grades, survey_name, survey_period_from,
      survey_period_until, survey_questions, target_population, population_count, response_count, usage_scope, survey_metrics,
      approval_status, created_by
    ) VALUES (
      p_company_id, draft.topic_key, draft.kind, draft.title, draft.summary, draft.version_no, draft.effective_from,
      draft.effective_until, draft.expires_at, draft.source_label, draft.audience_roles, draft.target_job_titles,
      draft.target_grades, draft.survey_name, draft.survey_period_from, draft.survey_period_until,
      draft.survey_questions, draft.target_population, draft.population_count, draft.response_count, draft.usage_scope, draft.survey_metrics,
      'draft', p_actor_id
    ) RETURNING id, public.company_knowledge_items.content_version INTO saved_id, saved_version;
  ELSE
    UPDATE public.company_knowledge_items item SET
      topic_key = draft.topic_key, kind = draft.kind, title = draft.title, summary = draft.summary,
      version_no = draft.version_no, effective_from = draft.effective_from, effective_until = draft.effective_until,
      expires_at = draft.expires_at, source_label = draft.source_label, audience_roles = draft.audience_roles,
      target_job_titles = draft.target_job_titles, target_grades = draft.target_grades, survey_name = draft.survey_name,
      survey_period_from = draft.survey_period_from, survey_period_until = draft.survey_period_until,
      survey_questions = draft.survey_questions, target_population = draft.target_population,
      population_count = draft.population_count, response_count = draft.response_count, usage_scope = draft.usage_scope,
      survey_metrics = draft.survey_metrics, content_version = item.content_version + 1, updated_at = now()
    WHERE item.id = p_item_id AND item.company_id = p_company_id AND item.approval_status = 'draft'
      AND item.content_version = p_expected_content_version
    RETURNING item.id, item.content_version INTO saved_id, saved_version;
    IF saved_id IS NULL THEN RAISE EXCEPTION 'company_knowledge_content_version_conflict' USING ERRCODE = 'PT409'; END IF;
    DELETE FROM public.company_knowledge_item_chunks existing_chunk WHERE existing_chunk.item_id = saved_id AND existing_chunk.company_id = p_company_id;
  END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(COALESCE(p_chunks, '[]'::jsonb)) AS value LOOP
    IF char_length(entry->>'heading') NOT BETWEEN 1 AND 200 OR char_length(entry->>'content') NOT BETWEEN 1 AND 4000 OR char_length(COALESCE(entry->>'sourceRef','')) > 160 THEN
      RAISE EXCEPTION 'invalid_company_knowledge_chunks' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.company_knowledge_item_chunks(company_id, item_id, chunk_no, heading, content, source_ref, reviewed)
    VALUES (p_company_id, saved_id, idx, entry->>'heading', entry->>'content', COALESCE(entry->>'sourceRef',''), p_mark_chunks_reviewed);
    idx := idx + 1;
  END LOOP;
  RETURN QUERY SELECT saved_id, saved_version;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES
  ('20261219000100', 'company_knowledge_chunks'),
  ('20261220000100', 'company_knowledge_survey_metrics');

commit;

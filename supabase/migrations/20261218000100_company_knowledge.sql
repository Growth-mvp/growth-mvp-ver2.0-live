BEGIN;

-- 役職・等級は本人評価ではなく、対象基準の適用可否を絞るための任意プロフィール項目。
ALTER TABLE public.user_company_profiles
  ADD COLUMN IF NOT EXISTS grade_label text
    CHECK (grade_label IS NULL OR char_length(grade_label) <= 80),
  ADD COLUMN IF NOT EXISTS knowledge_target_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS knowledge_target_verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE FUNCTION public.guard_user_company_profile_knowledge_target()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user <> 'service_role' AND (NEW.knowledge_target_verified_at IS NOT NULL OR NEW.knowledge_target_verified_by IS NOT NULL) THEN
      RAISE EXCEPTION 'knowledge_target_verification_is_admin_only' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user <> 'service_role' AND (
    NEW.knowledge_target_verified_at IS DISTINCT FROM OLD.knowledge_target_verified_at
    OR NEW.knowledge_target_verified_by IS DISTINCT FROM OLD.knowledge_target_verified_by
  ) THEN
    RAISE EXCEPTION 'knowledge_target_verification_is_admin_only' USING ERRCODE = '42501';
  END IF;
  IF NEW.job_title IS DISTINCT FROM OLD.job_title OR NEW.grade_label IS DISTINCT FROM OLD.grade_label THEN
    NEW.knowledge_target_verified_at := NULL;
    NEW.knowledge_target_verified_by := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_company_profiles_knowledge_target_guard
  BEFORE INSERT OR UPDATE ON public.user_company_profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_company_profile_knowledge_target();
REVOKE ALL ON FUNCTION public.guard_user_company_profile_knowledge_target() FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.company_knowledge_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  topic_key text NOT NULL CHECK (char_length(topic_key) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN (
    'official_policy', 'evaluation_criteria', 'survey_summary', 'organization_assessment_summary'
  )),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  summary text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 4000),
  version_no integer NOT NULL CHECK (version_no > 0),
  effective_from date NOT NULL,
  effective_until date,
  expires_at timestamptz NOT NULL,
  source_label text NOT NULL CHECK (char_length(source_label) BETWEEN 1 AND 250),
  audience_roles text[] NOT NULL DEFAULT ARRAY['admin', 'manager']::text[]
    CHECK (cardinality(audience_roles) > 0 AND audience_roles <@ ARRAY['admin', 'manager', 'member']::text[]),
  target_job_titles text[] NOT NULL DEFAULT '{}'::text[],
  target_grades text[] NOT NULL DEFAULT '{}'::text[],
  survey_name text,
  survey_period_from date,
  survey_period_until date,
  survey_questions jsonb,
  target_population text,
  population_count integer,
  response_count integer,
  usage_scope text,
  approval_status text NOT NULL DEFAULT 'draft'
    CHECK (approval_status IN ('draft', 'approved', 'revoked')),
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  revoked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  CONSTRAINT company_knowledge_effective_period_check
    CHECK (effective_until IS NULL OR effective_until >= effective_from),
  CONSTRAINT company_knowledge_survey_period_check
    CHECK (survey_period_until IS NULL OR survey_period_from IS NULL OR survey_period_until >= survey_period_from),
  CONSTRAINT company_knowledge_survey_count_check
    CHECK (population_count IS NULL OR (population_count >= 0 AND response_count >= 0 AND response_count <= population_count)),
  CONSTRAINT company_knowledge_approval_metadata_check
    CHECK (
      (approval_status = 'draft' AND approved_at IS NULL AND revoked_at IS NULL)
      OR (approval_status = 'approved' AND approved_at IS NOT NULL AND revoked_at IS NULL)
      OR (approval_status = 'revoked' AND approved_at IS NOT NULL AND revoked_at IS NOT NULL)
    ),
  CONSTRAINT company_knowledge_evaluation_target_check
    CHECK (kind <> 'evaluation_criteria' OR cardinality(target_job_titles) > 0 OR cardinality(target_grades) > 0),
  CONSTRAINT company_knowledge_aggregate_only_check
    CHECK (
      kind NOT IN ('survey_summary', 'organization_assessment_summary')
      OR (
        survey_name IS NOT NULL AND char_length(survey_name) BETWEEN 1 AND 200
        AND survey_period_from IS NOT NULL
        AND survey_questions IS NOT NULL AND jsonb_typeof(survey_questions) = 'array'
        AND target_population IS NOT NULL AND char_length(target_population) BETWEEN 1 AND 300
        AND population_count IS NOT NULL AND population_count >= 0
        AND response_count IS NOT NULL AND response_count >= 0 AND response_count <= population_count
        AND usage_scope IS NOT NULL AND char_length(usage_scope) BETWEEN 1 AND 500
      )
    ),
  UNIQUE (company_id, topic_key, version_no)
);

COMMENT ON TABLE public.company_knowledge_items IS
  '会社の承認済み方針・評価基準・匿名化された集計要約。回答原文、回答者名簿、個人査定、給与情報の列は設けない。';
COMMENT ON COLUMN public.company_knowledge_items.summary IS
  '管理者が確認・承認した要約のみ。社員アンケートは匿名化された集計内容に限定する。';
COMMENT ON COLUMN public.company_knowledge_items.audience_roles IS
  '会社メンバー権限ごとの閲覧対象。職種・等級の対象条件とは別に認可で適用する。';
COMMENT ON COLUMN public.company_knowledge_items.expires_at IS
  '必須の検索期限。期限後は検索対象から除外し、動的検索結果をキャッシュしない。';

CREATE INDEX company_knowledge_search_idx
  ON public.company_knowledge_items (company_id, approval_status, topic_key, version_no DESC, effective_from DESC);
CREATE INDEX company_knowledge_expiry_idx
  ON public.company_knowledge_items (company_id, expires_at);

-- 同一 topic の承認済み版で適用期間が重なると、どの版を根拠にするか曖昧になるため拒否する。
CREATE FUNCTION public.company_knowledge_prevent_overlapping_approved_versions()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.approval_status = 'approved' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.company_id::text || ':' || NEW.topic_key, 0));
    IF EXISTS (
      SELECT 1 FROM public.company_knowledge_items existing
      WHERE existing.company_id = NEW.company_id
        AND existing.topic_key = NEW.topic_key
        AND existing.id <> NEW.id
        AND existing.approval_status = 'approved'
        AND (existing.effective_until IS NULL OR NEW.effective_from <= existing.effective_until)
        AND (NEW.effective_until IS NULL OR existing.effective_from <= NEW.effective_until)
    ) THEN
      RAISE EXCEPTION 'approved_version_period_overlap' USING ERRCODE = '23P01';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER company_knowledge_prevent_overlapping_approved_versions
  BEFORE INSERT OR UPDATE OF approval_status, company_id, topic_key, effective_from, effective_until
  ON public.company_knowledge_items
  FOR EACH ROW EXECUTE FUNCTION public.company_knowledge_prevent_overlapping_approved_versions();
REVOKE ALL ON FUNCTION public.company_knowledge_prevent_overlapping_approved_versions() FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.company_knowledge_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_knowledge_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.company_knowledge_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_knowledge_items TO service_role;

CREATE POLICY company_knowledge_company_scoped_read
  ON public.company_knowledge_items FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.company_members membership
      WHERE membership.company_id = company_knowledge_items.company_id
        AND membership.user_id = auth.uid()
        AND (
          membership.role = 'admin'
          OR (
            company_knowledge_items.approval_status = 'approved'
            AND now() < company_knowledge_items.expires_at
            AND current_date >= company_knowledge_items.effective_from
            AND (company_knowledge_items.effective_until IS NULL OR current_date <= company_knowledge_items.effective_until)
            AND membership.role = ANY(company_knowledge_items.audience_roles)
            AND (
              cardinality(company_knowledge_items.target_job_titles) = 0
              OR EXISTS (
                SELECT 1 FROM public.user_company_profiles profile
                WHERE profile.company_id = membership.company_id
                  AND profile.user_id = membership.user_id
                  AND profile.knowledge_target_verified_at IS NOT NULL
                  AND lower(btrim(profile.job_title)) = ANY (
                    ARRAY(SELECT lower(btrim(value)) FROM unnest(company_knowledge_items.target_job_titles) AS target(value))
                  )
              )
            )
            AND (
              cardinality(company_knowledge_items.target_grades) = 0
              OR EXISTS (
                SELECT 1 FROM public.user_company_profiles profile
                WHERE profile.company_id = membership.company_id
                  AND profile.user_id = membership.user_id
                  AND profile.knowledge_target_verified_at IS NOT NULL
                  AND lower(btrim(profile.grade_label)) = ANY (
                    ARRAY(SELECT lower(btrim(value)) FROM unnest(company_knowledge_items.target_grades) AS target(value))
                  )
              )
            )
          )
        )
    )
  );

COMMIT;

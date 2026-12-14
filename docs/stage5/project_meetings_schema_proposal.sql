-- STAGE5 プロジェクト議事録の保存先の提案。既存のマイグレーション履歴の対象外。
-- 適用前に docs/stage5/project-meetings.md の権限と検証条件を確認する。
BEGIN;

CREATE TABLE public.stage5_project_meetings (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  strategy_id uuid NOT NULL REFERENCES public.strategy_data(id) ON DELETE CASCADE,
  department_id text NOT NULL CHECK (char_length(department_id) BETWEEN 1 AND 100),
  project_id text NOT NULL CHECK (char_length(project_id) BETWEEN 1 AND 100),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  meeting_date date NOT NULL,
  participants text NOT NULL CHECK (char_length(participants) <= 1000),
  participant_ids uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(participant_ids) <= 50),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 16000),
  minutes jsonb NOT NULL CHECK (jsonb_typeof(minutes) = 'object'),
  status text NOT NULL CHECK (status IN ('draft', 'published')),
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'published' OR notes = '')
);

ALTER TABLE public.stage5_project_meetings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.stage5_project_meetings FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.stage5_project_meetings TO service_role;

CREATE INDEX stage5_project_meetings_history_idx
  ON public.stage5_project_meetings (company_id, strategy_id, project_id, department_id, status, meeting_date DESC, updated_at DESC);
CREATE INDEX stage5_project_meetings_participants_idx
  ON public.stage5_project_meetings USING GIN (participant_ids);

COMMIT;

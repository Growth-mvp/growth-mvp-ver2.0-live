BEGIN;

-- AI二次利用は、個人ルームのケース・依頼・管理者インサイトとは別の、本人が書いた要約だけに限定する。
CREATE TABLE public.org_alignment_consented_ai_knowledge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  summary text NOT NULL CHECK (char_length(btrim(summary)) BETWEEN 1 AND 1200),
  purpose text NOT NULL DEFAULT 'org_change_consultation'
    CHECK (purpose = 'org_change_consultation'),
  audience_roles text[] NOT NULL
    CHECK (cardinality(audience_roles) > 0 AND audience_roles <@ ARRAY['admin', 'manager', 'member']::text[]),
  expires_at timestamptz NOT NULL,
  share_consent_at timestamptz NOT NULL,
  ai_reuse_consent_at timestamptz,
  approval_status text NOT NULL DEFAULT 'pending_review'
    CHECK (approval_status IN ('pending_review', 'approved', 'rejected', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  revoked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  CONSTRAINT org_alignment_consented_ai_approval_check CHECK (
    (approval_status IN ('pending_review', 'rejected') AND approved_at IS NULL AND revoked_at IS NULL)
    OR (approval_status = 'approved' AND approved_at IS NOT NULL AND revoked_at IS NULL)
    OR (approval_status = 'revoked' AND approved_at IS NOT NULL AND revoked_at IS NOT NULL)
  )
);

COMMENT ON TABLE public.org_alignment_consented_ai_knowledge IS
  '本人が別途共有・保存とAI二次利用に同意し、管理者承認した組織変革ルームの要約。個人ルームの原文、ケースID、回答者名簿、管理者集計は含めない。';
COMMENT ON COLUMN public.org_alignment_consented_ai_knowledge.share_consent_at IS
  '共有・保存への本人同意時刻。行の作成自体がこの同意を必須とする。';
COMMENT ON COLUMN public.org_alignment_consented_ai_knowledge.ai_reuse_consent_at IS
  'AI回答への二次利用に対する別個の本人同意時刻。NULL の行は検索されない。';
COMMENT ON COLUMN public.org_alignment_consented_ai_knowledge.audience_roles IS
  '二次利用可能な実際の会社メンバー権限。';
COMMENT ON COLUMN public.org_alignment_consented_ai_knowledge.summary IS
  '本人が組織的な観点で書き直した共有要約。回答原文や本人・第三者を特定できる情報は登録しない。';

CREATE INDEX org_alignment_consented_ai_company_status_idx
  ON public.org_alignment_consented_ai_knowledge (company_id, approval_status, expires_at);
CREATE INDEX org_alignment_consented_ai_owner_idx
  ON public.org_alignment_consented_ai_knowledge (company_id, owner_user_id, created_at DESC);

ALTER TABLE public.org_alignment_consented_ai_knowledge ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.org_alignment_consented_ai_knowledge FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.org_alignment_consented_ai_knowledge TO service_role;

COMMIT;

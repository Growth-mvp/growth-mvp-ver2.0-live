-- STAGE4 草案反映は、署名を検証する server-only API 経由に限定する。
-- 新RPCの actor ID は API が検証済みBearerから導出して渡し、関数内でも
-- company_members を再確認する。クライアントからは service_role RPC を呼べない。
BEGIN;

CREATE OR REPLACE FUNCTION public.stage4_use_draft_verified(
  p_company_id uuid,
  p_strategy_id uuid,
  p_project_id text,
  p_expected_version integer,
  p_actor_user_id uuid,
  p_ai_draft jsonb,
  p_user_edits jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := p_actor_user_id;
  v_row public.stage4_plan_documents%rowtype;
  v_updated public.stage4_plan_documents%rowtype;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('status', 'DENIED');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.company_members cm
    WHERE cm.company_id = p_company_id
      AND cm.user_id = v_uid
      AND cm.role IN ('admin', 'manager')
  ) THEN
    RETURN jsonb_build_object('status', 'DENIED');
  END IF;

  IF p_ai_draft IS NULL OR jsonb_typeof(p_ai_draft) <> 'object' OR p_ai_draft = '{}'::jsonb
     OR p_user_edits IS NULL OR jsonb_typeof(p_user_edits) <> 'object' THEN
    RETURN jsonb_build_object('status', 'INVALID');
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.strategy_data s,
         jsonb_array_elements(coalesce(s.departments, '[]'::jsonb)) d,
         jsonb_array_elements(coalesce(d -> 'projects', '[]'::jsonb)) p
    WHERE s.id = p_strategy_id
      AND s.company_id = p_company_id
      AND p ->> 'id' = p_project_id
  ) THEN
    RETURN jsonb_build_object('status', 'NOT_FOUND');
  END IF;

  SELECT * INTO v_row
  FROM public.stage4_plan_documents d
  WHERE d.company_id = p_company_id
    AND d.strategy_id = p_strategy_id
    AND d.project_id = p_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'NOT_FOUND');
  END IF;
  IF v_row.status <> 'DRAFT' OR v_row.started THEN
    RETURN jsonb_build_object('status', 'NOT_READY');
  END IF;
  IF v_row.version <> p_expected_version THEN
    RETURN jsonb_build_object('status', 'CONFLICT', 'version', v_row.version);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_each(p_user_edits) n
    WHERE NOT (v_row.user_edits ? n.key)
       OR v_row.user_edits -> n.key <> n.value
  ) THEN
    RETURN jsonb_build_object('status', 'INVALID');
  END IF;

  UPDATE public.stage4_plan_documents d
  SET ai_draft = p_ai_draft,
      user_edits = p_user_edits,
      version = d.version + 1,
      updated_by = v_uid
  WHERE d.id = v_row.id
    AND d.company_id = p_company_id
    AND d.strategy_id = p_strategy_id
    AND d.project_id = p_project_id
    AND d.version = p_expected_version
  RETURNING * INTO v_updated;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'CONFLICT');
  END IF;
  RETURN jsonb_build_object('status', 'REPLACED', 'row', to_jsonb(v_updated));
END;
$$;

-- The SECURITY DEFINER owner must match the existing table-owner trigger contract.
DO $$
DECLARE
  v_table_owner name;
BEGIN
  SELECT pg_get_userbyid(c.relowner)::name INTO v_table_owner
  FROM pg_class c
  WHERE c.oid = 'public.stage4_plan_documents'::regclass;
  IF v_table_owner IS DISTINCT FROM 'postgres'::name THEN
    RAISE EXCEPTION 'stage4_plan_documents owner must be postgres for stage4_use_draft_verified';
  END IF;
END;
$$;
ALTER FUNCTION public.stage4_use_draft_verified(uuid, uuid, text, integer, uuid, jsonb, jsonb)
  OWNER TO postgres;

REVOKE ALL ON FUNCTION public.stage4_use_draft_verified(uuid, uuid, text, integer, uuid, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stage4_use_draft_verified(uuid, uuid, text, integer, uuid, jsonb, jsonb)
  TO service_role;

-- Close the direct authenticated Data API path. Keep the old function body for
-- dependency-safe rollback planning, but do not leave it callable by any API role.
REVOKE ALL ON FUNCTION public.stage4_use_draft(uuid, uuid, text, integer, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

-- PHASE3 ID07: keep owner provisioning and invite acceptance atomic and retry-safe.
-- These SECURITY DEFINER RPCs are called only by server routes using service_role.

CREATE OR REPLACE FUNCTION public.provision_company(p_user_id uuid, p_company_name text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_company_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_company_name IS NULL OR btrim(p_company_name) = '' THEN
    RAISE EXCEPTION 'invalid_input' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user_id) THEN
    RAISE EXCEPTION 'user_not_found' USING ERRCODE = '42501';
  END IF;

  -- Serialize concurrent retries for one owner; the two inserts below commit together.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  SELECT cm.company_id INTO v_company_id
  FROM public.company_members cm
  WHERE cm.user_id = p_user_id
  ORDER BY cm.company_id
  LIMIT 1;
  IF v_company_id IS NOT NULL THEN
    RETURN v_company_id;
  END IF;

  INSERT INTO public.companies (name, created_by)
  VALUES (btrim(p_company_name), p_user_id)
  RETURNING id INTO v_company_id;

  INSERT INTO public.company_members (company_id, user_id, role)
  VALUES (v_company_id, p_user_id, 'admin');

  RETURN v_company_id;
END;
$$;

REVOKE ALL ON FUNCTION public.provision_company(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_company(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.accept_company_invite(p_invite_id uuid, p_user_id uuid, p_email text)
RETURNS TABLE(company_id uuid, role text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_invite public.company_invites%ROWTYPE;
  v_user_email text;
  v_email_confirmed_at timestamptz;
  v_role text;
BEGIN
  SELECT lower(btrim(u.email)), u.email_confirmed_at
  INTO v_user_email, v_email_confirmed_at
  FROM auth.users u
  WHERE u.id = p_user_id;

  IF p_user_id IS NULL OR v_user_email IS NULL THEN
    RAISE EXCEPTION 'user_not_found' USING ERRCODE = '42501';
  END IF;
  IF v_email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'email_not_confirmed' USING ERRCODE = '42501';
  END IF;

  SELECT i.* INTO v_invite
  FROM public.company_invites i
  WHERE i.id = p_invite_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invite_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_user_email <> lower(btrim(coalesce(p_email, '')))
     OR v_user_email <> lower(btrim(v_invite.email)) THEN
    RAISE EXCEPTION 'email_mismatch' USING ERRCODE = '42501';
  END IF;

  IF v_invite.accepted_at IS NOT NULL THEN
    IF v_invite.accepted_by = p_user_id THEN
      SELECT cm.role INTO v_role
      FROM public.company_members cm
      WHERE cm.company_id = v_invite.company_id AND cm.user_id = p_user_id;
      IF v_role IS NOT NULL THEN
        RETURN QUERY SELECT v_invite.company_id, v_role;
        RETURN;
      END IF;
    END IF;
    RAISE EXCEPTION 'invite_already_used' USING ERRCODE = 'P0001';
  END IF;

  IF v_invite.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'invite_expired' USING ERRCODE = 'P0001';
  END IF;

  SELECT cm.role INTO v_role
  FROM public.company_members cm
  WHERE cm.company_id = v_invite.company_id AND cm.user_id = p_user_id;

  IF v_role IS NULL THEN
    v_role := v_invite.role;
    INSERT INTO public.company_members (company_id, user_id, role)
    VALUES (v_invite.company_id, p_user_id, v_role);
  ELSE
    v_role := CASE
      WHEN v_role = 'admin' OR (v_role = 'manager' AND v_invite.role = 'member') THEN v_role
      ELSE v_invite.role
    END;
    UPDATE public.company_members cm
    SET role = v_role
    WHERE cm.company_id = v_invite.company_id AND cm.user_id = p_user_id;
  END IF;

  UPDATE public.company_invites i
  SET accepted_at = clock_timestamp(), accepted_by = p_user_id
  WHERE i.id = p_invite_id AND i.accepted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invite_already_used' USING ERRCODE = 'P0001';
  END IF;

  RETURN QUERY SELECT v_invite.company_id, v_role;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_company_invite(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_company_invite(uuid, uuid, text) TO service_role;

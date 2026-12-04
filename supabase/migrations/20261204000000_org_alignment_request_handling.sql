-- 組織変革ルーム：個別依頼の返答・追加確認・担当・既読（1段階目）
-- 適用順：この migration を先に適用し、そのあと新アプリを反映する（新アプリは requester_read_at・messages の表を読む）。
-- 返答と状態変更は同じ関数の中で保存する。関数はサービスロールだけが呼び、呼び出し元は API が本人確認したうえで渡す。
-- 管理者の返答は本人へ届く文章。管理者メモ（requests.admin_note）は本人へ返さない（API の項目から外す）。

ALTER TABLE public.org_alignment_requests
  ADD COLUMN IF NOT EXISTS requester_read_at timestamptz,
  ADD COLUMN IF NOT EXISTS submitted_summary text
    CHECK (submitted_summary IS NULL OR char_length(submitted_summary) BETWEEN 1 AND 2000);

CREATE TABLE IF NOT EXISTS public.org_alignment_request_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES public.org_alignment_requests(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  sender_role text NOT NULL CHECK (sender_role IN ('requester', 'admin')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS org_alignment_request_messages_request_idx
  ON public.org_alignment_request_messages (request_id, created_at);

ALTER TABLE public.org_alignment_request_messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.org_alignment_request_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.org_alignment_request_messages TO authenticated;

-- 閲覧：同じ会社の管理者、または、この依頼の本人（氏名付きは requested_by、匿名は保護領域）。
-- 列の参照は表の名前で修飾する（修飾しないと、副問い合わせ内の列と比べてしまい、他人の依頼も見えてしまう）。
DROP POLICY IF EXISTS org_alignment_request_messages_select_scoped ON public.org_alignment_request_messages;
CREATE POLICY org_alignment_request_messages_select_scoped ON public.org_alignment_request_messages
  FOR SELECT TO authenticated
  USING (
    fn_is_company_admin(org_alignment_request_messages.company_id)
    OR EXISTS (
      SELECT 1 FROM public.org_alignment_requests r
      WHERE r.id = org_alignment_request_messages.request_id
        AND r.requested_by = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.org_alignment_request_requesters q
      WHERE q.request_id = org_alignment_request_messages.request_id
        AND q.user_id = auth.uid()
    )
  );

-- 管理者メモ（admin_note）は、利用者（authenticated）の列の参照から外す。依頼の表は API（サービスロール）からだけ読む。
REVOKE SELECT ON public.org_alignment_requests FROM anon, authenticated;
GRANT SELECT (id, company_id, case_id, requested_by, requested_at, status, handled_by, handled_at, created_at, updated_at, requester_read_at)
  ON public.org_alignment_requests TO authenticated;

CREATE OR REPLACE FUNCTION public.org_alignment_request_reply(
  p_actor uuid,
  p_request_id uuid,
  p_body text,
  p_complete boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid;
  v_status text;
  v_message uuid;
  v_new_status text;
BEGIN
  SELECT r.company_id, r.status INTO v_company, v_status
  FROM public.org_alignment_requests r WHERE r.id = p_request_id FOR UPDATE;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'request_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.company_members cm
    WHERE cm.company_id = v_company AND cm.user_id = p_actor AND cm.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF p_body IS NULL OR char_length(btrim(p_body)) = 0 THEN
    RAISE EXCEPTION 'empty_body' USING ERRCODE = '22023';
  END IF;

  v_new_status := CASE
    WHEN p_complete THEN 'resolved'
    WHEN v_status = 'pending' THEN 'reviewing'
    ELSE v_status
  END;

  INSERT INTO public.org_alignment_request_messages (request_id, company_id, sender_role, body)
  VALUES (p_request_id, v_company, 'admin', btrim(p_body))
  RETURNING id INTO v_message;

  UPDATE public.org_alignment_requests
  SET status = v_new_status,
      handled_by = p_actor,
      handled_at = now(),
      updated_at = now()
  WHERE id = p_request_id;

  RETURN jsonb_build_object('messageId', v_message, 'status', v_new_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.org_alignment_request_post_message(
  p_actor uuid,
  p_request_id uuid,
  p_body text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid;
  v_message uuid;
BEGIN
  SELECT r.company_id INTO v_company
  FROM public.org_alignment_requests r
  WHERE r.id = p_request_id
    AND (
      r.requested_by = p_actor
      OR EXISTS (SELECT 1 FROM public.org_alignment_request_requesters q WHERE q.request_id = r.id AND q.user_id = p_actor)
    );
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'not_requester' USING ERRCODE = '42501';
  END IF;
  IF p_body IS NULL OR char_length(btrim(p_body)) = 0 THEN
    RAISE EXCEPTION 'empty_body' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.org_alignment_request_messages (request_id, company_id, sender_role, body)
  VALUES (p_request_id, v_company, 'requester', btrim(p_body))
  RETURNING id INTO v_message;

  RETURN v_message;
END;
$$;

CREATE OR REPLACE FUNCTION public.org_alignment_request_mark_read(
  p_actor uuid,
  p_request_id uuid
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_read timestamptz := now();
BEGIN
  UPDATE public.org_alignment_requests r
  SET requester_read_at = v_read
  WHERE r.id = p_request_id
    AND (
      r.requested_by = p_actor
      OR EXISTS (SELECT 1 FROM public.org_alignment_request_requesters q WHERE q.request_id = r.id AND q.user_id = p_actor)
    );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_requester' USING ERRCODE = '42501';
  END IF;
  RETURN v_read;
END;
$$;

CREATE OR REPLACE FUNCTION public.org_alignment_request_assign(
  p_actor uuid,
  p_request_id uuid,
  p_assignee uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company uuid;
  v_status text;
  v_new_status text;
BEGIN
  SELECT r.company_id, r.status INTO v_company, v_status
  FROM public.org_alignment_requests r WHERE r.id = p_request_id FOR UPDATE;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'request_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.company_members cm
    WHERE cm.company_id = v_company AND cm.user_id = p_actor AND cm.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.company_members cm
    WHERE cm.company_id = v_company AND cm.user_id = p_assignee AND cm.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'assignee_not_admin' USING ERRCODE = '22023';
  END IF;

  v_new_status := CASE WHEN v_status = 'pending' THEN 'reviewing' ELSE v_status END;

  UPDATE public.org_alignment_requests
  SET handled_by = p_assignee,
      handled_at = now(),
      status = v_new_status,
      updated_at = now()
  WHERE id = p_request_id;

  RETURN jsonb_build_object('assignee', p_assignee, 'status', v_new_status);
END;
$$;

REVOKE ALL ON FUNCTION public.org_alignment_request_reply(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_request_post_message(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_request_mark_read(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.org_alignment_request_assign(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.org_alignment_request_reply(uuid, uuid, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_request_post_message(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_request_mark_read(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.org_alignment_request_assign(uuid, uuid, uuid) TO service_role;

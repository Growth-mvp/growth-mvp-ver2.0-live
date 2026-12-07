-- 計画書の差し替え（stage4_use_draft）は管理職・管理者のみに限定する。
-- 一般社員は計画書を編集できない方針（API・UI・DB を揃える）。SECURITY DEFINER のため、関数側の役割条件が必要。
-- 関数の定義以外は変更しない。適用前に本番の現在の関数定義を保存しておくこと。
begin;
create or replace function public.stage4_use_draft(
  p_company_id uuid,
  p_strategy_id uuid,
  p_project_id text,
  p_expected_version integer,
  p_ai_draft jsonb,
  p_user_edits jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.stage4_plan_documents%rowtype;
  v_updated public.stage4_plan_documents%rowtype;
begin
  if v_uid is null then
    return jsonb_build_object('status', 'DENIED');
  end if;
  if not exists (
    select 1 from public.company_members cm
    where cm.company_id = p_company_id
      and cm.user_id = v_uid
      and cm.role in ('admin', 'manager')
  ) then
    return jsonb_build_object('status', 'DENIED');
  end if;

  if p_ai_draft is null or jsonb_typeof(p_ai_draft) <> 'object' or p_ai_draft = '{}'::jsonb
     or p_user_edits is null or jsonb_typeof(p_user_edits) <> 'object' then
    return jsonb_build_object('status', 'INVALID');
  end if;

  if not exists (
    select 1
    from public.strategy_data s,
         jsonb_array_elements(coalesce(s.departments, '[]'::jsonb)) d,
         jsonb_array_elements(coalesce(d -> 'projects', '[]'::jsonb)) p
    where s.id = p_strategy_id
      and s.company_id = p_company_id
      and p ->> 'id' = p_project_id
  ) then
    return jsonb_build_object('status', 'NOT_FOUND');
  end if;

  select * into v_row
  from public.stage4_plan_documents d
  where d.company_id = p_company_id
    and d.strategy_id = p_strategy_id
    and d.project_id = p_project_id
  for update;
  if not found then
    return jsonb_build_object('status', 'NOT_FOUND');
  end if;
  if v_row.status <> 'DRAFT' or v_row.started then
    return jsonb_build_object('status', 'NOT_READY');
  end if;
  if v_row.version <> p_expected_version then
    return jsonb_build_object('status', 'CONFLICT', 'version', v_row.version);
  end if;

  if exists (
    select 1
    from jsonb_each(p_user_edits) n
    where not (v_row.user_edits ? n.key)
       or v_row.user_edits -> n.key <> n.value
  ) then
    return jsonb_build_object('status', 'INVALID');
  end if;

  update public.stage4_plan_documents d
  set ai_draft = p_ai_draft,
      user_edits = p_user_edits,
      version = d.version + 1,
      updated_by = v_uid
  where d.id = v_row.id
    and d.version = p_expected_version
  returning * into v_updated;
  if not found then
    return jsonb_build_object('status', 'CONFLICT');
  end if;
  return jsonb_build_object('status', 'REPLACED', 'row', to_jsonb(v_updated));
end;
$$;

revoke all on function public.stage4_use_draft(uuid, uuid, text, integer, jsonb, jsonb) from public;
grant execute on function public.stage4_use_draft(uuid, uuid, text, integer, jsonb, jsonb) to authenticated;
commit;

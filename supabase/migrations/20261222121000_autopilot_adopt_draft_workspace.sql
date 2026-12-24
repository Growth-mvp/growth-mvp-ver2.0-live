create or replace function public.autopilot_adopt_plans(
  p_company_id uuid, p_strategy_id uuid, p_actor_user_id uuid,
  p_expected_revision integer, p_expected_version integer,
  p_departments jsonb, p_state jsonb, p_plans jsonb
) returns void
language plpgsql
set search_path = ''
as $$
declare
  plan jsonb;
begin
  perform public.stage3_confirm_strategy_book(
    p_company_id, p_strategy_id, p_actor_user_id, p_expected_revision,
    p_expected_version, p_departments, jsonb_set(p_state, '{status}', '"confirmed"'::jsonb)
  );

  -- The confirmation RPC validates its input as a final state. Adoption only
  -- registers the selected projects, so preserve the original workspace status.
  if p_state->>'status' = 'draft' then
    update public.stage3_strategy_books
       set state = jsonb_set(state, '{status}', '"draft"'::jsonb)
     where company_id = p_company_id and strategy_id = p_strategy_id;
    if not found then
      raise exception 'invalid_state';
    end if;
  end if;

  for plan in select value from jsonb_array_elements(p_plans)
  loop
    insert into public.stage4_plan_documents (
      company_id, strategy_id, project_id, status, version, ai_draft, user_edits,
      adopted, adoption, created_by, updated_by
    ) values (
      p_company_id, p_strategy_id, plan->>'projectId', 'DRAFT', 1, plan->'bundle', '{}'::jsonb,
      true, jsonb_build_object('version', 1, 'by', p_actor_user_id, 'at', now(), 'edits', '{}'::jsonb),
      p_actor_user_id, p_actor_user_id
    );
  end loop;
end;
$$;

revoke execute on function public.autopilot_adopt_plans(uuid, uuid, uuid, integer, integer, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.autopilot_adopt_plans(uuid, uuid, uuid, integer, integer, jsonb, jsonb, jsonb)
  to service_role;

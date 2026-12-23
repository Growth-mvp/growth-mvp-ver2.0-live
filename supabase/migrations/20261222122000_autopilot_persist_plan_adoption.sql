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
  saved_adoption boolean;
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
      created_by, updated_by
    ) values (
      p_company_id, p_strategy_id, plan->>'projectId', 'DRAFT', 1, plan->'bundle', '{}'::jsonb,
      p_actor_user_id, p_actor_user_id
    );

    -- The insert guard initializes a new document as unadopted.
    update public.stage4_plan_documents
       set adopted = true,
           adoption = jsonb_build_object(
             'version', 1, 'by', p_actor_user_id, 'at', now(), 'edits', '{}'::jsonb
           ),
           version = 2,
           updated_by = p_actor_user_id
     where company_id = p_company_id and strategy_id = p_strategy_id
       and project_id = plan->>'projectId' and status = 'DRAFT' and version = 1
    returning adopted and adoption is not null and version = 2 into saved_adoption;

    if saved_adoption is distinct from true then
      raise exception 'autopilot_plan_adoption_not_saved';
    end if;
  end loop;
end;
$$;

revoke execute on function public.autopilot_adopt_plans(uuid, uuid, uuid, integer, integer, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.autopilot_adopt_plans(uuid, uuid, uuid, integer, integer, jsonb, jsonb, jsonb)
  to service_role;

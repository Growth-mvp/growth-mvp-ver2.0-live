-- 20261210_gpt_live_reserve_remaining_apply.sql の切り戻し。gpt_live_reserve を 20261209 の定義（10引数）へ戻す。
-- 実行は承認後のみ。既存の予約行は変更しない。
begin;

drop function if exists public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer, boolean);

create function public.gpt_live_reserve(
  p_reservation_id uuid,
  p_request_id uuid,
  p_company_id uuid,
  p_user_id uuid,
  p_strategy_id uuid,
  p_reserved_seconds integer,
  p_max_user_open integer,
  p_max_company_open integer,
  p_monthly_seconds_user integer,
  p_monthly_seconds_company integer
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month_start timestamptz := date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo';
  v_open integer;
  v_used bigint;
begin
  if not exists (
    select 1 from public.company_members where company_id = p_company_id and user_id = p_user_id
  ) then
    return 'forbidden';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('gpt_live:user:' || p_user_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('gpt_live:company:' || p_company_id::text, 0));

  if exists (select 1 from public.gpt_live_sessions where user_id = p_user_id and request_id = p_request_id) then
    return 'duplicate';
  end if;

  select count(*) into v_open from public.gpt_live_sessions
    where user_id = p_user_id and expires_at > now();
  if v_open >= p_max_user_open then return 'concurrency_user'; end if;

  select count(*) into v_open from public.gpt_live_sessions
    where company_id = p_company_id and expires_at > now();
  if v_open >= p_max_company_open then return 'concurrency_company'; end if;

  select coalesce(sum(reserved_seconds - released_seconds), 0) into v_used from public.gpt_live_sessions
    where user_id = p_user_id and created_at >= v_month_start;
  if v_used + p_reserved_seconds > p_monthly_seconds_user then return 'quota_user'; end if;

  select coalesce(sum(reserved_seconds - released_seconds), 0) into v_used from public.gpt_live_sessions
    where company_id = p_company_id and created_at >= v_month_start;
  if v_used + p_reserved_seconds > p_monthly_seconds_company then return 'quota_company'; end if;

  insert into public.gpt_live_sessions (reservation_id, request_id, company_id, user_id, strategy_id, reserved_seconds, expires_at)
  values (
    p_reservation_id, p_request_id, p_company_id, p_user_id, p_strategy_id, p_reserved_seconds,
    now() + make_interval(secs => p_reserved_seconds)
  );
  return 'ok';
end;
$$;

revoke all on function public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer) to service_role;
commit;

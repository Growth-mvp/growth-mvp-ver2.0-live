-- GPT-Live 予約の変更：残り利用時間の範囲で予約する（未適用。本番適用は検証結果の報告後に承認を得る）。
-- 前提：20261209_gpt_live_quota_apply.sql が適用済みであること。切り戻しは 20261210_gpt_live_reserve_remaining_rollback.sql。
-- 変更点は予約量の決定だけ。判定の順序・同時接続・要求IDの扱い・精算は変えない。
begin;

create or replace function public.gpt_live_reserve(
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
  v_used_user bigint;
  v_used_company bigint;
  v_reserve integer;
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

  select coalesce(sum(reserved_seconds - released_seconds), 0) into v_used_user from public.gpt_live_sessions
    where user_id = p_user_id and created_at >= v_month_start;
  select coalesce(sum(reserved_seconds - released_seconds), 0) into v_used_company from public.gpt_live_sessions
    where company_id = p_company_id and created_at >= v_month_start;

  -- 残りが1分未満の場合は開始しない。それ以上なら、残りの範囲で予約する。
  if p_monthly_seconds_user - v_used_user < 60 then return 'quota_user'; end if;
  if p_monthly_seconds_company - v_used_company < 60 then return 'quota_company'; end if;

  v_reserve := least(p_reserved_seconds, p_monthly_seconds_user - v_used_user, p_monthly_seconds_company - v_used_company);

  insert into public.gpt_live_sessions (reservation_id, request_id, company_id, user_id, strategy_id, reserved_seconds, expires_at)
  values (
    p_reservation_id, p_request_id, p_company_id, p_user_id, p_strategy_id, v_reserve,
    now() + make_interval(secs => v_reserve)
  );
  return 'ok';
end;
$$;

revoke all on function public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer) to service_role;
commit;

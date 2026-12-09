-- GPT-Live の利用枠・同時接続・終了記録（未適用。開発環境で確認するまで実行しない。本番には適用しない）
-- 方針：開始時に最大時間を予約し、返金はしない。終了APIは記録だけを更新し、枠も同時接続の占有も解放しない。
-- 結果は戻り値で返し、業務上の拒否で SQLSTATE を発生させない（AGENTS.md の DB エラーコードのルール）。

create table if not exists public.gpt_live_sessions (
  reservation_id uuid primary key,
  request_id uuid not null,
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null,
  strategy_id uuid not null,
  reserved_seconds integer not null check (reserved_seconds > 0),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz,
  constraint gpt_live_sessions_user_request_key unique (user_id, request_id)
);

create index if not exists gpt_live_sessions_user_created_idx on public.gpt_live_sessions (user_id, created_at);
create index if not exists gpt_live_sessions_company_created_idx on public.gpt_live_sessions (company_id, created_at);

alter table public.gpt_live_sessions enable row level security;
revoke all on public.gpt_live_sessions from anon, authenticated;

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
  v_used bigint;
begin
  if not exists (
    select 1 from public.company_members where company_id = p_company_id and user_id = p_user_id
  ) then
    return 'forbidden';
  end if;

  -- 利用者、企業の順に取得する。順序を固定して、並行する開始どうしの競合と、デッドロックを防ぐ。
  perform pg_advisory_xact_lock(hashtextextended('gpt_live:user:' || p_user_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('gpt_live:company:' || p_company_id::text, 0));

  -- 同じ要求の再送は、一度だけ計上する。
  if exists (select 1 from public.gpt_live_sessions where user_id = p_user_id and request_id = p_request_id) then
    return 'duplicate';
  end if;

  select count(*) into v_open from public.gpt_live_sessions
    where user_id = p_user_id and expires_at > now();
  if v_open >= p_max_user_open then return 'concurrency_user'; end if;

  select count(*) into v_open from public.gpt_live_sessions
    where company_id = p_company_id and expires_at > now();
  if v_open >= p_max_company_open then return 'concurrency_company'; end if;

  select coalesce(sum(reserved_seconds), 0) into v_used from public.gpt_live_sessions
    where user_id = p_user_id and created_at >= v_month_start;
  if v_used + p_reserved_seconds > p_monthly_seconds_user then return 'quota_user'; end if;

  select coalesce(sum(reserved_seconds), 0) into v_used from public.gpt_live_sessions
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

-- 終了の記録のみ。返金も同時接続の解放もしない（終了APIを使った枠の取り戻しを防ぐ）。
-- 予約した本人の予約だけを記録し、企業IDを返す。他人の予約・存在しない予約は null。何度呼んでも結果は変わらない。
create or replace function public.gpt_live_close(p_reservation_id uuid, p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
begin
  update public.gpt_live_sessions
    set ended_at = coalesce(ended_at, now())
    where reservation_id = p_reservation_id and user_id = p_user_id
    returning company_id into v_company;
  return v_company;
end;
$$;

revoke all on function public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.gpt_live_close(uuid, uuid) from public, anon, authenticated;
grant execute on function public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer) to service_role;
grant execute on function public.gpt_live_close(uuid, uuid) to service_role;

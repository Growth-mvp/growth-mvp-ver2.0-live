-- 本番適用SQL（GPT-Live 利用枠）。承認後に backup-prod.ps1 -Mode Apply で、承認済みの SHA-256 と一致する場合のみ実行する。
-- 全体を 1 トランザクションで適用する（途中で失敗したら全て取り消される）。
begin;
-- GPT-Live の利用枠・同時接続・精算（未適用。本番には適用しない。切り戻しは 20261209_gpt_live_quota_rollback.sql）
-- 方針：
--   * 開始時に最大時間を予約する（返金は精算時のみ）。
--   * 精算はサーバーが OpenAI の session.closed から得た最終利用量で行う（ブラウザの自己申告は使わない）。
--   * 終了が確認できない予約は、予約した最大時間のまま計上し、同時接続の枠は期限まで占有する（安全側）。
--   * 業務上の拒否は戻り値で返し、SQLSTATE を発生させない（AGENTS.md の DB エラーコードのルール）。

create table if not exists public.gpt_live_sessions (
  reservation_id uuid primary key,
  request_id uuid not null,
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null,
  strategy_id uuid not null,
  reserved_seconds integer not null check (reserved_seconds > 0),
  released_seconds integer not null default 0 check (released_seconds >= 0 and released_seconds <= reserved_seconds),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  live_session_id text check (live_session_id is null or char_length(live_session_id) between 1 and 200),
  settlement text not null default 'open' check (settlement in ('open', 'unconfirmed', 'settled')),
  actual_seconds integer check (actual_seconds is null or actual_seconds >= 0),
  settled_at timestamptz,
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

-- OpenAI のセッションIDを予約に結び付ける。結び付けは一度だけ。
create or replace function public.gpt_live_bind_session(p_reservation_id uuid, p_user_id uuid, p_live_session_id text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.gpt_live_sessions
    set live_session_id = p_live_session_id
    where reservation_id = p_reservation_id
      and user_id = p_user_id
      and live_session_id is null
      and settlement = 'open';
  return found;
end;
$$;

-- 精算。p_actual_seconds は OpenAI の session.closed から得た最終利用量（取得できない場合は null）。
-- 戻り値: 'settled'（精算した）、'unconfirmed'（終了を確認できず、予約のまま）、'already_settled'（精算済み）、'not_found'（予約なし・他人の予約）。
-- 精算は行ロックの下で一度だけ行う。再送や並行の呼び出しで返金が二重になることはない。
create or replace function public.gpt_live_settle(p_reservation_id uuid, p_user_id uuid, p_actual_seconds integer)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.gpt_live_sessions%rowtype;
  v_actual integer;
begin
  select * into r from public.gpt_live_sessions
    where reservation_id = p_reservation_id and user_id = p_user_id
    for update;
  if not found then return 'not_found'; end if;
  if r.settlement = 'settled' then return 'already_settled'; end if;

  if p_actual_seconds is null then
    update public.gpt_live_sessions set settlement = 'unconfirmed' where reservation_id = p_reservation_id;
    return 'unconfirmed';
  end if;

  v_actual := greatest(p_actual_seconds, 0);
  update public.gpt_live_sessions
    set settlement = 'settled',
        settled_at = now(),
        actual_seconds = v_actual,
        released_seconds = r.reserved_seconds - least(v_actual, r.reserved_seconds),
        expires_at = least(expires_at, now())
    where reservation_id = p_reservation_id;
  return 'settled';
end;
$$;

revoke all on function public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.gpt_live_bind_session(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.gpt_live_settle(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer) to service_role;
grant execute on function public.gpt_live_bind_session(uuid, uuid, text) to service_role;
grant execute on function public.gpt_live_settle(uuid, uuid, integer) to service_role;
commit;

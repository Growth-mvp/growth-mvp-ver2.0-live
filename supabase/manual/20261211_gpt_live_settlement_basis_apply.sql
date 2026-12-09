-- GPT-Live 精算の区別と未確認予約の暫定精算（本番適用の対象）。
-- 前提：20261209_gpt_live_quota_apply.sql と 20261210_gpt_live_reserve_remaining_apply.sql が適用済みであること。
-- 切り戻しは 20261211_gpt_live_settlement_basis_rollback.sql（列は残す。記録を削除しない）。
-- 互換性：追加する列は null 可（既存の行・旧アプリは影響を受けない）。gpt_live_settle の引数と戻り値は変えない。
--        settlement_basis は確定精算（openai_confirmed）と暫定精算（provisional_heartbeat）を区別するための記録。
begin;

alter table public.gpt_live_sessions
  add column if not exists last_heartbeat_at timestamptz,
  add column if not exists close_refused_count integer not null default 0 check (close_refused_count >= 0),
  add column if not exists close_refused_first_at timestamptz,
  add column if not exists settlement_basis text check (settlement_basis is null or settlement_basis in ('openai_confirmed', 'provisional_heartbeat'));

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
        settlement_basis = 'openai_confirmed',
        released_seconds = r.reserved_seconds - least(v_actual, r.reserved_seconds),
        expires_at = least(expires_at, now())
    where reservation_id = p_reservation_id;
  return 'settled';
end;
$$;

-- OpenAI の利用量を取得できない記録の暫定精算。呼び出し側が、開始時刻と最終ハートビート時刻から保守的な秒数を算定して渡す。
create or replace function public.gpt_live_settle_provisional(p_reservation_id uuid, p_user_id uuid, p_provisional_seconds integer)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.gpt_live_sessions%rowtype;
  v_provisional integer;
begin
  select * into r from public.gpt_live_sessions
    where reservation_id = p_reservation_id and user_id = p_user_id
    for update;
  if not found then return 'not_found'; end if;
  if r.settlement = 'settled' then return 'already_settled'; end if;

  v_provisional := greatest(0, least(coalesce(p_provisional_seconds, 0), r.reserved_seconds));
  update public.gpt_live_sessions
    set settlement = 'settled',
        settled_at = now(),
        actual_seconds = v_provisional,
        settlement_basis = 'provisional_heartbeat',
        released_seconds = r.reserved_seconds - v_provisional,
        expires_at = least(expires_at, now())
    where reservation_id = p_reservation_id;
  return 'settled_provisional';
end;
$$;

revoke all on function public.gpt_live_settle(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.gpt_live_settle_provisional(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.gpt_live_settle(uuid, uuid, integer) to service_role;
grant execute on function public.gpt_live_settle_provisional(uuid, uuid, integer) to service_role;
commit;

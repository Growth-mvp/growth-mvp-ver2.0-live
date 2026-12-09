-- 20261211_gpt_live_settlement_basis_apply.sql の切り戻し。関数を 20261209 の定義へ戻し、暫定精算の関数を削除する。
-- 追加した列（last_heartbeat_at・close_refused_*・settlement_basis）は、記録を残すため削除しない。
-- 実行は承認後のみ。既存の予約行は変更しない。
begin;

drop function if exists public.gpt_live_settle_provisional(uuid, uuid, integer);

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

revoke all on function public.gpt_live_settle(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.gpt_live_settle(uuid, uuid, integer) to service_role;
commit;

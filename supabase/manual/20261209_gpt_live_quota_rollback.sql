-- 切り戻し（本番で実行する場合は石原の承認を得てから）。gpt_live_sessions の記録が消える。
begin;
drop function if exists public.gpt_live_settle(uuid, uuid, integer);
drop function if exists public.gpt_live_bind_session(uuid, uuid, text);
drop function if exists public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer);
drop table if exists public.gpt_live_sessions;
commit;

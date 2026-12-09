-- 20261209_gpt_live_quota.sql の切り戻し（未適用。本番で実行する場合は石原の承認を得てから）
-- 注意：gpt_live_sessions の記録（利用枠の集計の元データ）が消える。実行前に記録の要否を確認する。

drop function if exists public.gpt_live_close(uuid, uuid);
drop function if exists public.gpt_live_reserve(uuid, uuid, uuid, uuid, uuid, integer, integer, integer, integer, integer);
drop table if exists public.gpt_live_sessions;

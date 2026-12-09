-- 孤立セッション回収の定期実行（未適用。承認前は実行しない）
-- 前提（本番では未導入。導入には承認が必要）:
--   * 拡張機能 pg_cron と pg_net を有効化する（本番は現在どちらも未インストール）。
--   * 秘密値は Supabase Vault に登録する（値はこのファイルに書かない）。
--   * <PRODUCTION_APP_ORIGIN> は本番アプリの https の起点（例: https://...vercel.app）に置き換える。
--   * 秘密値 gpt_live_sweep_secret は Vercel の GPT_LIVE_SWEEP_SECRET と同じ値にする。

-- 1) 秘密値の登録（値は手で入力する。このファイルに値を書かない）
-- select vault.create_secret('<値は手で入力>', 'gpt_live_sweep_secret', 'GPT-Live orphan session sweep');

-- 2) 5分ごとに /api/live/sweep を呼ぶ
-- select cron.schedule(
--   'gpt-live-sweep',
--   '*/5 * * * *',
--   $$
--   select net.http_post(
--     url := '<PRODUCTION_APP_ORIGIN>/api/live/sweep',
--     headers := jsonb_build_object(
--       'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'gpt_live_sweep_secret'),
--       'Content-Type', 'application/json'
--     ),
--     body := '{}'::jsonb
--   );
--   $$
-- );

-- 切り戻し（ジョブの停止）
-- select cron.unschedule('gpt-live-sweep');

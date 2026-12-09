-- GPT-Live 孤立セッション回収ジョブ（本番適用は承認済み・SHA-256 指定の Apply モードで実行する）
-- 前提: pg_cron と pg_net は導入済み。Vault の gpt_live_sweep_secret は登録済み（値はこのファイルに書かない）。
-- 秘密値は実行時に Vault から読むため、cron.job の定義には秘密値が残らない。
-- 切り戻し: select cron.unschedule('gpt-live-sweep');
begin;
select cron.schedule(
  'gpt-live-sweep',
  '*/5 * * * *',
  $job$
  select net.http_post(
    url := 'https://growth-mvp-ver2-0-live.vercel.app/api/live/sweep',
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'gpt_live_sweep_secret'),
      'Content-Type', 'application/json'
    ),
    timeout_milliseconds := 60000
  );
  $job$
);
commit;

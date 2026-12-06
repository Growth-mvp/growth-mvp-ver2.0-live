-- 【読み取り専用】財務実績DBガードの適用前後のCPU負荷比較。
-- 方法：適用の直前（T0）と、適用後の同じ時間幅（例：10分）の後（T1）に、同じ SQL を2回実行する。
-- 1秒あたりの値 = (T1の累計 - T0の累計) ÷ 経過秒。Supabase ダッシュボードの CPU 使用率・メモリとあわせて記録する。
-- 値は変更しない。pg_stat_statements が無い場合は C を読み飛ばす。

-- A. strategy_data の更新の累計（トリガーの対象。適用後に増えても負荷は小さいはず）
SELECT now() AS 取得時刻,
       n_tup_upd AS 更新の累計,
       n_tup_hot_upd AS HOT更新の累計,
       n_live_tup AS 生きている行数
FROM pg_stat_user_tables
WHERE schemaname = 'public' AND relname = 'strategy_data';

-- B. コミット・ロールバックの累計（データベース全体）
SELECT now() AS 取得時刻,
       xact_commit AS コミット累計,
       xact_rollback AS ロールバック累計,
       blks_hit AS キャッシュ命中の累計,
       blks_read AS ディスク読み取りの累計
FROM pg_stat_database
WHERE datname = current_database();

-- C. 関数・トリガーに関わる文の実行回数（pg_stat_statements が有効な場合のみ）
SELECT now() AS 取得時刻,
       left(query, 120) AS 文の先頭,
       calls AS 実行回数累計,
       round(total_exec_time::numeric, 1) AS 合計実行時間ms
FROM pg_stat_statements
WHERE query ILIKE '%strategy_data%' OR query ILIKE '%stage5_%'
ORDER BY total_exec_time DESC
LIMIT 15;

-- D. 接続の状態（aborted・idle in transaction の増減を見る）
SELECT now() AS 取得時刻, state AS 状態, count(*) AS 接続数
FROM pg_stat_activity
WHERE datname = current_database()
GROUP BY state
ORDER BY 接続数 DESC;

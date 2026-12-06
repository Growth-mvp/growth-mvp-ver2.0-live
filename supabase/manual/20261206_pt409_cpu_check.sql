-- 【読み取り専用】CPU高負荷の改善確認。適用前・適用直後・30分後など、同じ条件で複数回実行して比較する。
-- 値は変更しない。取得時刻（now()）と下の数値を並べて記録し、差分÷経過秒で1秒あたりを求める。

-- A. 接続の状態（aborted と idle in transaction の増減を見る）
SELECT now() AS 取得時刻,
       state AS 状態,
       count(*) AS 接続数
FROM pg_stat_activity
WHERE datname = current_database()
GROUP BY state
ORDER BY 接続数 DESC;

-- B. コミット・ロールバックの累計（2回の差分 ÷ 経過秒 = 1秒あたり）
SELECT now() AS 取得時刻,
       xact_commit AS コミット累計,
       xact_rollback AS ロールバック累計,
       deadlocks AS デッドロック累計
FROM pg_stat_database
WHERE datname = current_database();

-- C. 重い文の上位（set_config の実行回数。pg_stat_statements が有効な場合のみ）
SELECT now() AS 取得時刻,
       left(query, 120) AS 文の先頭,
       calls AS 実行回数累計,
       round(total_exec_time::numeric, 1) AS 合計実行時間ms
FROM pg_stat_statements
WHERE query ILIKE '%set_config%'
ORDER BY calls DESC
LIMIT 10;

-- D. 40001 由来の再試行の目安（stage4 の表の UPDATE を含む接続の数）
SELECT now() AS 取得時刻,
       state AS 状態,
       count(*) AS 接続数
FROM pg_stat_activity
WHERE datname = current_database()
  AND query ILIKE '%stage4_plan_documents%'
GROUP BY state;

-- E. 異常接続の候補（停止はしない。停止が必要な場合は pid を控えて石原の承認を得る）
SELECT pid AS 接続ID,
       usename AS 利用者,
       application_name AS アプリ,
       state AS 状態,
       now() - state_change AS 状態の継続時間,
       left(query, 160) AS 直近の文
FROM pg_stat_activity
WHERE datname = current_database()
  AND state LIKE 'idle in transaction%'
ORDER BY state_change
LIMIT 50;

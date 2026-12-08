# ローカル検証環境（隔離 Supabase）の構築と初期化

本番DB・本番設定・顧客データには接続しない。接続先は 127.0.0.1 のみ。`.env.local` は変更しない（接続先は起動プロセスの環境変数で上書きする）。

## 構成

- `supabase/config.toml`: ローカル専用の設定（project_id `growth-local-stack`、ポート 58320〜58329、Studio 無効）。
- `supabase/migrations/`（Git 対象外・構築時にコピー）: 基盤スキーマ `00000000000000_base_schema.sql` のみ。
- `supabase/pending/`（Git 対象外・構築時にコピー）: 基盤スキーマの後に適用するマイグレーション。
- `seed/seed.mjs`: 架空の検証企業、3 つの役割のアカウント、戦略データを投入する。接続先が 127.0.0.1 以外なら中止する。
- `local.env`（Git 対象外）: ローカルの鍵。

## 構築手順

1. Docker Desktop を起動する。
2. 基盤スキーマを `supabase/migrations/` にコピーする（`supabase/schema_remote_20260708.sql` → `00000000000000_base_schema.sql`）。
3. `npx supabase@2.122.1 start --workdir verify/local-stack`
4. 後続マイグレーションを `supabase/pending/` に置く。次の対象は、基盤スキーマより後の日付のうち、基盤に無い内容を含むもの（内容判定の結果は下記）。
5. 各 SQL を `ON_ERROR_ROLLBACK on` 付きで流す:
   `{ echo '\set ON_ERROR_ROLLBACK on'; cat FILE; } | docker exec -i supabase_db_growth-local-stack psql -U postgres -d postgres -X -q`
6. 鍵を取得する: `npx supabase@2.122.1 status --workdir verify/local-stack -o env` の API_URL・ANON_KEY・SERVICE_ROLE_KEY を `local.env` に保存する。
7. `node verify/local-stack/seed/seed.mjs`

## 初期化手順（検証データだけをやり直す）

`node verify/local-stack/seed/seed.mjs` は、同じ UUID の行を `on conflict` で更新する。データを消す場合は、ローカル DB に対して `docker exec supabase_db_growth-local-stack psql -U postgres -d postgres -c "truncate companies cascade;"` のように実行する（ローカルの DB だけが対象）。スタックごと消す場合は `npx supabase@2.122.1 stop --workdir verify/local-stack --no-backup`。

## 接続先の確認

- `local.env` の API_URL が `http://127.0.0.1:58321` であること。
- アプリは `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_URL` を上の API_URL に上書きして起動する（`.env.local` は読むが変更しない）。
- seed.mjs は API_URL のホストが 127.0.0.1 / localhost 以外なら実行を拒否する。

## 内容判定の結果（基盤スキーマとの照合）

- 基盤に既にある（適用しない）: `20260212130000_create_company_invites`（テーブルは基盤にある。このファイルは `unique (...) where ...` の表の制約が PostgreSQL で無効な構文のため、リポジトリ側の修正が必要）、`20260219_add_stage1_benchmarks_column`、`20260603_add_swot_suggestions_column`、`20260610180000_add_source_insight_to_shared_topics`、`20260617_create_org_alignment_requests`。
- 適用した（`ON_ERROR_ROLLBACK` で、既存の重複オブジェクトだけを読み飛ばす）: 上記以外の 2026 年 6 月以降、2026 年 10 月〜12 月のマイグレーション（29 件から上記 5 件を除いた数）。

## 再現できない範囲（リポジトリに定義が無い）

本番ではリポジトリ外で作られたと見られ、ローカルでは再現できないもの。

- `stage4_plan_documents`（STAGE4 の計画書。`20261208000000_stage4_use_draft_writer_roles` と、STAGE4 の計画書 API が参照する）。
- `memberships` / `members`（旧テーブル。`20260610130000`・`20260617_create_org_alignment_stage_reflection_candidates` の一部のポリシー）。
- `stage4_use_draft` 関数、`phase1_acl_table_before`、`org_alignment_*` の `visibility` 列。
- `20261207000100_business_acl_snapshot_rpc` は、PHASE1 の前提テーブルが無いため、その時点で中止するガードがある。

これらを推測で作ると、本番と同じ状態を再現できない。本番の該当スキーマの提供、または石原の承認による代替スキーマの作成が必要。

# 本番バックアップの隔離環境への復元検証（2026-12-08）

## 結論

- 既存の暗号化バックアップ（`prephase3-20261207-20261207-225546`）は復号でき、SHA-256 と manifest が一致した。
- 隔離環境（127.0.0.1 限定の使い捨て PostgreSQL 17.12）への復元は、schema・表・件数・移行履歴・会社スコープが一致した。
- 一方、`rls_private` スキーマがバックアップ対象外のため、RLS ポリシー 8 件とトリガー 1 件が復元されなかった。権限ガードが欠けた状態のため、この復元物には一般利用者を接続しない。
- 判定：**条件付き不合格**（データ復元は合格、権限ガードの復元は不合格）。
- 本番DBへの接続・変更、サービス停止、Vercel 設定変更、新規バックアップの取得は行っていない。

## 対象バックアップ

| 項目 | 内容 |
|---|---|
| ファイル | `%LOCALAPPDATA%\growth-backup\dumps\prephase3-20261207-20261207-225546.dump.enc`（+ `.roles.enc`、manifest） |
| 取得手順 | 既存の `%LOCALAPPDATA%\growth-backup\scripts\backup-prod.ps1`（`Dump` モード、2026-12-07 22:55） |
| 取得時サーバー版 | PostgreSQL 17.4（pg_dump 17.12） |
| 対象 schema | `public`、`auth`、`storage`、`supabase_migrations` |
| TOC エントリ数 | 1039（manifest と一致） |
| 暗号化の往復検証 | 取得時 True |
| 平文 SHA-256 | 復号後に manifest の値と一致（True） |

## 実施内容

1. `backup-prod.ps1 -Mode Decrypt` で `dump` と `roles` を一時フォルダへ復号。パスフレーズは不要（DPAPI の鍵を使用）。復号後の SHA-256 を manifest と照合。
2. 既存の隔離環境を確認したところ、常駐する PostgreSQL サーバーは無かった（`eval/db` の PGlite は in-process で、Supabase の schema 全体は含まない）。
   そのため `%LOCALAPPDATA%\pgtools\pg17` の既存バイナリで、`127.0.0.1` のみに待ち受ける使い捨てクラスタを作成した（データは一時フォルダ内、検証後に削除）。
3. Supabase 標準ロール 14 件を NOLOGIN で作成（名称のみ、パスワードは扱っていない）。
4. `pg_restore --no-owner --no-tablespaces` で専用 DB に復元。
5. 件数・移行履歴・RLS・ポリシー・会社スコープ・代表データの保存と読戻しを確認。
6. クラスタ停止、平文ダンプ・復元ログ・一時ファイルを削除。

## 結果

| 確認項目 | 結果 |
|---|---|
| 復号と SHA-256 照合 | 合格（一致） |
| 復元エラー | 10 件（うち 1 件は `public` 既存の通知で無害）。残り 9 件は `rls_private` 未存在（下記） |
| 表の件数（74 表） | 合格。ダンプ内 COPY データの件数と全表一致、合計 16,386 行 |
| 移行履歴 | 合格。`supabase_migrations.schema_migrations` は 15 件、最新 `20261208000000`（本番記録と一致） |
| RLS 有効表（4 schema） | 62（TOC の ROW SECURITY 62 と一致） |
| RLS ポリシー | 88（TOC の POLICY 96 から失敗 8 件を引いた数と一致） |
| 会社・所属・招待 | companies 13、company_members 17、company_invites 57（本番記録と一致） |
| 会社スコープ（`company_id` の孤児行） | `story_versions` に 297 件（会社が存在しない行）。他の表は 0 件。元ダンプ内のデータ状態であり、復元による不具合ではない（中身は記録しない） |
| 代表データの保存・読戻し | `progress_logs` へ 1 件保存し読戻し 1 件。`strategy_data` の revision 付き更新（3706 → 3707）1 行 |
| 一般利用者ロールによる読取り | `strategy_data`：自社 1 件を読取り、他社 0 件（会社スコープ合格） |
| 一般利用者ロールによる読取り | `progress_logs`：自社の行が 0 件。SELECT ポリシーが復元されていないため（下記） |

注：書込みは隔離環境のスーパーユーザーで実施したため、書込み時の RLS は適用されない。RLS の確認は一般利用者ロールの読取りのみ。

## 復元できなかった範囲

### rls_private の未バックアップ（主要な不合格要因）

`rls_private` は RLS ポリシーとトリガーが参照する関数の置き場（`supabase/migrations/20261207000100_business_acl_snapshot_rpc.sql` などで作成）だが、`backup-prod.ps1` の `$Schemas`（`public, auth, storage, supabase_migrations`）に含まれない。そのため、次の 9 件が復元されなかった。

| 種別 | 対象 |
|---|---|
| RLS ポリシー（8 件） | `okrs`：`phase1_okrs_member_insert_guard`、`phase1_okrs_member_update_guard` / `progress_logs`：`phase1_progress_insert_guard`、`phase1_progress_update_guard`、`progress_logs_insert`、`progress_logs_update`、`progress_logs_select`、`progress_logs_delete` |
| トリガー（1 件） | `progress_logs.progress_logs_guard_identity_trg` |

影響：
- `progress_logs` は SELECT ポリシーが無いため、一般利用者は自社の行も読めない（閉じた状態）。
- PHASE1 で追加した書込みガードが欠けるため、復元物の権限は本番より弱い。
- 本番の全ポリシーを再現するには、`rls_private` の関数定義を含むバックアップが必要。

### バックアップ対象外のデータ・設定

- 上記 4 schema 以外の全 schema（`rls_private` を含む）。
- Storage の実ファイル本体（pg_dump は `storage` のメタデータのみ。Supabase の一般的な仕様で、本ダンプでの確認は未実施）。
- Auth の設定（プロバイダ、MFA、メール設定など）、Data API の設定、Edge Functions、Vercel の環境変数。
- ロールの属性とパスワード（`.roles.enc` は別ファイルで、本試験では復元していない）。
- 所有者（owner）：`--no-owner` のため、所有者の一致は未検証。

### 試験環境と本番の差

- サーバー版：本番 17.4、隔離 17.12（マイナー版の差）。
- 隔離の接続ユーザーはスーパーユーザー。本番の `postgres` と権限が異なる。
- 画面経由の保存、Auth 実トークンによる接続、Supabase の PostgREST 経路は未検証。

## 機密データの扱い

- 平文ダンプ・平文 SQL は `%LOCALAPPDATA%\growth-backup\tmp` に一時的に作成し、検証後に削除した（通常の削除であり、安全消去ではない）。
- パスフレーズは使用していない。
- 検証用クラスタは停止し、データディレクトリを削除した。
- 本報告書には、会社 ID・メール・顧客本文・認証情報を記録していない。
- 暗号化バックアップ 2 組（`precutover-…`、`prephase3-…`）は読取りのみで、変更していない。

## PHASE1 既存証跡の整理（DB 照合）

| 項目 | 状態 |
|---|---|
| 実バックアップからの復元試験 | 本報告で条件付き不合格（上記）。PHASE1 報告書の「未実施」を、本報告書の結果で置き換えるものではない |
| 本番 DB の独立照合（`strategy_data.departments` の財務実績、`csv_finance_data.financePlanAssumptions`、`okrsV2` の実績・履歴、AI 承認の保存種別） | 未実施。本番の認証情報と、対象を特定する手動確認の値（会社・対象年月・時刻）が今回の環境に提供されていないため |
| 画面検証（STAGE2〜6 の保存、旧タブ、AI 承認付き保存、KPI 実績登録など） | 未実施のまま。今回の指示により再実施していない |

本番の読取り照合は、経営者が Supabase SQL Editor で `supabase/manual/20261208_phase1_final_readonly_check.sql` を実行する手順が既存の計画である。本作業では本番に接続していない。

## 追加試験：rls_private 追加後の再取得と復元（2026-12-08・承認済み）

承認に基づき、`backup-prod.ps1` の `$Schemas` に `rls_private` を追加し、新規バックアップを取得して復元試験を行った。前回の試験（上記）は変更せず、既存の合格済み検証は再実施していない。

| 項目 | 結果 |
|---|---|
| 新規バックアップ | `prerlsprivate-20261208-20261208-084449`（既存の `Dump` モード）。対象 schema は public、auth、storage、supabase_migrations、rls_private |
| 取得・検証 | 往復検証 True、ロールダンプ True、Verify の平文 SHA-256 一致 True、TOC 1061 エントリ（前回 1039） |
| 復元 | エラー 1 件（`public` が既に存在する通知のみ）。前回の `rls_private` 未存在エラー 9 件は解消 |
| 表・行数 | 74 表、16,440 行。ダンプ内 COPY データの件数と全表一致 |
| ポリシー・トリガー・RLS | ポリシー 96（TOC の POLICY 96 と一致）、ユーザートリガー 38、RLS 有効表 62、`progress_logs_guard_identity_trg` あり |
| 関数 | `rls_private` の関数 9、対象 5 schema の関数 94（TOC の FUNCTION 94 と一致） |
| 移行履歴 | 最新 `20261209000000`（PHASE3 migration を含む時点の取得） |
| 会社スコープ | `story_versions` の孤児行 297（前回と同じ・既存データの状態）。他の表は 0 |
| 代表データの保存・読戻し | `progress_logs` へ 1 件保存し読戻し OK。`strategy_data` の revision 付き更新 3706→3707 |
| 一般利用者ロールの読取り | `progress_logs` の自社行 1 件を読取り（前回は 0 件）。他社行 0。`strategy_data` は自社 1 件、他社 0 |
| 一般利用者ロールの書込みガード | 本人担当の OKR を指定した INSERT は成功。`okr_id` を指定しない INSERT と、他人名義の INSERT は RLS で拒否（42501） |

前回の不合格要因（`rls_private` の未バックアップによる 9 件の欠落）は、今回の取得・復元で解消した。隔離環境は試験後に停止し、平文ダンプと作業フォルダを削除した。新規バックアップの暗号化ファイルは承認に基づき保管する。

## 残りの対応

- 本番 DB の独立照合（PHASE1 の財務・AI 承認・KPI 実績）は、本番の認証情報と対象の特定値が提供されるまで未実施。
- 復元物への利用者接続は、今回の結果により技術的には可能になったが、PHASE1 の画面検証と本番照合の結果を経営者が確認するまで接続しない。

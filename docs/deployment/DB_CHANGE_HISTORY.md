# 本番 Supabase の DB 変更履歴

**性質**: 本番 DB に対して実施した変更の記録。追記のみ（過去の記録は書き換えない）。
**記録の区分**: 「実施者の申告」は、実施者が報告した内容。「確認済み」は別の方法（SQL Editor での条件式の確認など）で確認した内容。「未確認」は確認していないもの。
**記録しないもの**: 接続情報、サービスロールキー、顧客の業務データ。

---

## 変更 1: `generated_plans` テーブルの作成（SQL v6）

| 項目 | 内容 |
|---|---|
| 対象 | `public.generated_plans` |
| 内容 | 経営計画書の保存テーブル（`(company_id, strategy_id, audience)` で一意）、索引、ガード関数 `generated_plans_guard()`、トリガー `trg_generated_plans_guard`、SELECT ポリシー `generated_plans_select` |
| 権限（定義） | RLS 有効。`PUBLIC`・`anon`・`authenticated` の全権限を取り消し、`authenticated` に SELECT のみを付与。`service_role` に全権限 |
| 実施者 | 実施者の申告 |
| 適用した SQL | v6。適用版の全文は本記録に含まれていない（**未確認**） |
| 確認 | 申告: RLS 有効、`authenticated` は SELECT のみ、`service_role` が書き込み、トリガー有効、localhost からの保存成功 |
| 未確認事項 | (1) リポジトリの `MIGRATION_GENERATED_PLANS.sql` は「DRAFT / 未適用」のヘッダのままで、適用版と一致するか未確認。一致を断定しない。(2) 本番の ACL（`anon`・`PUBLIC` に権限が無いこと）の直接確認は未実施。(3) トリガーの定義の直接確認は未実施 |
| 関連 | 設計: [docs/design/STAKEHOLDER_PLAN_DESIGN.md](../design/STAKEHOLDER_PLAN_DESIGN.md)、検証: `scripts/sql/generated_plans_verify.sql`（ステージング用） |
| ロールバック | 本番適用後に問題が出た場合のみ。`DROP TABLE IF EXISTS public.generated_plans; DROP FUNCTION IF EXISTS public.generated_plans_guard();`（承認後に実行） |

**適用版の確認方法（次に必要な作業）**: 実際に適用した SQL の全文を、Supabase のマイグレーション履歴または SQL Editor の実行履歴から入手し、リポジトリの SQL と差分を取る。差分があれば、適用版を正として本記録を更新する。

---

## 変更 2: `strategy_data` の `strategy_delete` ポリシーの変更

| 項目 | 内容 |
|---|---|
| 対象 | `public.strategy_data` のポリシー `strategy_delete`（DELETE） |
| 実施日 | 2026-10-19（実施者の申告） |
| 変更前 | 会社への所属があれば DELETE 可能（ダンプ上の定義から推定。**変更前の条件式の実物は未確認**） |
| 変更後 | 所属会社で `role = 'admin'` の場合のみ DELETE 可能 |
| 変更 SQL | 下記（実施者の申告） |
| 確認 | 本番 SQL Editor で変更後の条件式を確認（申告）。**ロール別の DELETE の実動作テストは未実施** |
| 変更していない操作 | SELECT・INSERT・UPDATE のポリシー |

**変更 SQL（実施者の申告）**

```sql
ALTER POLICY strategy_delete
ON public.strategy_data
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.company_members m
    WHERE m.user_id = auth.uid()
      AND m.company_id = strategy_data.company_id
      AND m.role = 'admin'
  )
);
```

**ロールバック（変更前の条件式が確認できるまでは未完成）**

変更前の条件式の実物（`pg_policies` の `qual`）を記録してから、次の形で戻す。変更前の条件式は、2026-07-08 のダンプでは次の形と記録されているが、本番の実物での確認は未実施。

```sql
ALTER POLICY strategy_delete
ON public.strategy_data
TO authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.company_members m
    WHERE m.user_id = auth.uid()
      AND m.company_id = strategy_data.company_id
  )
);
```

**変更前後の確認 SQL（読み取りのみ）**

```sql
SELECT policyname, cmd, roles, permissive, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'strategy_data' AND cmd = 'DELETE';
```

**未確認事項**

1. 変更前の条件式の実物（ロールバックに必要）。
2. 変更後の `pg_policies` の出力を、本記録に保存すること。
3. admin 以外（manager・member・所属していない利用者）の DELETE が拒否されること（ステージングでのテストが必要。本番での実行は、テストデータの作成を伴うため承認が必要）。
4. admin の DELETE が成功すること（同上）。
5. member の STAGE4 の通常更新（UPDATE）が影響を受けないこと（変更の対象外のため影響しないはずだが、確認は未実施）。

**影響の確認（コード確認）**: アプリのコードには、`strategy_data` の行を削除する処理は無い。会社の一括削除（`app/api/admin/data-management/delete-all`）はサービスロールで列を初期化する（行は削除しない）。そのため、アプリの通常の操作への影響は無い。

---

## 変更 3: `org_alignment_requests` への依頼者表示情報の追加（migration 20261205000000）

| 項目 | 内容 |
|---|---|
| 対象 | `public.org_alignment_requests` に列 `requester_display_name`・`requester_department` を追加。関数 `public.org_alignment_create_request` の8引数版を追加（6引数の旧版は残す） |
| 内容 | 氏名付き個別依頼の申告情報を依頼単位で保存する。匿名依頼には保存しない（NULL）。氏名は空・空白を拒否する（列の CHECK と関数の両方で検査） |
| 権限（定義） | 8引数関数は `PUBLIC`・`anon`・`authenticated` の実行を取り消し、`service_role` にのみ付与。新しい列は利用者（authenticated）の SELECT に含めない |
| 実施日 | 2026-12-05（実施者の申告） |
| 実施者 | 実施者の申告（SQL Editor で適用SQLを実行） |
| 適用した SQL | `supabase/manual/20261205_org_alignment_request_identity_apply.sql`（コミット bff53286）。本体は `supabase/migrations/20261205000000_org_alignment_request_identity.sql` と同一（末尾のコメントと空行の位置のみ異なる） |
| 確認（SQL Editor、事後確認SQLの結果） | 移行履歴に 20261205000000 が1件、前提の記録 4 件あり。列 2 件と CHECK（空白の拒否、120文字上限）あり。8引数関数あり、氏名必須の検査あり、SECURITY DEFINER。旧6引数関数は残存。権限：anon・authenticated は実行不可、service_role は実行可。authenticated は両列の SELECT 不可。匿名依頼で氏名・部署が入っている行 0 件、名前付き依頼で空白の氏名 0 件。件数：依頼 5 件、名前付き依頼で氏名列が NULL のまま 3 件（適用前に作られた依頼。管理者画面はアカウントの氏名を表示） |
| 未確認事項 | (1) 適用前の読み取り確認SQLの結果は本記録に含まれていない。(2) 適用SQLの実行ログ（SQL Editor の結果表示）の保存は未確認。(3) 本番アプリの認証付き画面での動作確認は未実施。(4) 名前付き依頼の新規作成で氏名を空にした場合の拒否は、本番での試験データ作成を伴うため未確認（承認が必要） |
| ロールバック | `supabase/manual/20261205_org_alignment_request_identity_rollback.sql`（承認後のみ実行。アプリを先に戻すこと。氏名・部署の値が残っていれば中止する） |

---

## 変更 4: 個別依頼からの生成案を保存する関数の追加（migration 20261205000100）

| 項目 | 内容 |
|---|---|
| 対象 | 関数 `public.org_alignment_store_generated_topic(uuid,uuid,uuid,integer,jsonb)` を追加。既存の表・行は変更しない |
| 内容 | AI生成と個人情報照合に成功した依頼の論点案を、公開前の下書きとして依頼ごとに1件保存する。版の一致を確認し、公開済みの論点は更新しない |
| 権限（定義） | `PUBLIC`・`anon`・`authenticated` の実行を取り消し、`service_role` にのみ付与 |
| 実施日 | 2026-12-05（実施者の申告） |
| 実施者 | 実施者の申告（SQL Editor で適用SQLを実行） |
| 適用した SQL | `supabase/manual/20261205_org_alignment_store_generated_topic_apply.sql`（PR #32 のコミット 7d322c47）。本体は `supabase/migrations/20261205000100_org_alignment_store_generated_topic.sql` と同一 |
| 確認 | 実施者の申告: SQL Editor の結果の1行 `20261205000100 / org_alignment_store_generated_topic` が返った（移行履歴への記録を確認）。適用SQL内の事後の権限検査が通った後に記録が残る構成のため、記録の1行が返ったことで適用の完了を判断（事後検査の結果表は未保存） |
| 未確認事項 | (1) 適用SQLの実行ログ全体の保存は未確認。(2) 生成案の保存を本番の認証付き画面で実行する確認は未実施（本番での試験データ作成を伴うため承認が必要）。(3) 競合時の409の動作は未確認 |
| ロールバック | 本件用の切り戻しSQLは作成していない。問題が出た場合は、関数の削除と移行履歴の取り消しを別途承認を得て作成する |

---

## 記録の追加ルール

- 変更を行うたびに、本ファイルに新しい項目を追記する（既存の項目は書き換えない）。
- 申告の内容は「実施者の申告」と明記する。確認した内容は、確認の方法（SQL Editor、カタログ、ログ等）を明記する。
- 適用した SQL の全文と、ロールバック SQL を必ず残す。

---

## 変更 5: 全社すり合わせルームの活動データ構造（未適用）

| 項目 | 内容 |
|---|---|
| 対象 | テーマ責任者、複数回の開催、招集・出欠、非公開議事録、承認済み活動履歴を保存する5表と、共有テーマ表の終了記録列 |
| 内容 | 公開テーマ本体から会議・参加者・非公開議事録・活動履歴を分離する。活動の更新では共有テーマの `published_at` を更新せず、STAGE3/4候補の版判定を維持する。旧公開形式（`publication_state IS NULL`、`visibility = 'company'`）のテーマも対象にする |
| 権限（定義） | 各表のRLSを有効化し、`PUBLIC`・`anon`・`authenticated` の直接権限を取り消す。API専用の `service_role` 操作は会社所属・テーマ責任者・管理者を関数内で再確認する |
| 実施状態 | **未適用**。この作業では本番DB・隔離DBのいずれにも書き込んでいない |
| 変更 SQL | [supabase/migrations/20261205000200_org_alignment_room_activity.sql](../../supabase/migrations/20261205000200_org_alignment_room_activity.sql)（適用候補の全文。デプロイ前に隔離環境で検証する） |
| ロールバック SQL | [supabase/manual/20261205_org_alignment_room_activity_rollback.sql](../../supabase/manual/20261205_org_alignment_room_activity_rollback.sql)。新規データまたは終了記録が存在すれば例外で停止する。実行前にデータ退避が必要 |
| 未確認事項 | (1) まだ隔離DBでの適用・権限・RPC動作を検証していない。(2) 対象アプリのTypeScript依存物がこのcheckoutになく型チェック未実施。(3) 本番への適用・デプロイは承認後の別作業 |

---

## 変更 6: 全社すり合わせルームの活動データ構造（migration 20261205000200）

| 項目 | 内容 |
|---|---|
| 対象 | テーマ責任者、複数回の開催、招集・出欠、非公開議事録、承認済み活動履歴を保存する5表と、共有テーマ表の終了記録列 |
| 内容 | 変更5のSQLを適用。公開テーマ本体の `published_at` や既存テーマ行は更新しない。会議等の活動データは空の状態で作成 |
| 実施日 | 2026-12-05（実施者の申告） |
| 実施者 | 実施者の申告（Supabase SQL Editorで適用SQLを実行） |
| 適用先 | Supabase project `yuerkbxpivdhaikrnsar`、`main / PRODUCTION` branch（デモ用DBとの実施者申告） |
| 適用した SQL | [supabase/manual/20261205_org_alignment_room_activity_apply.sql](../../supabase/manual/20261205_org_alignment_room_activity_apply.sql)。migration本文、前提確認、事後条件、migration履歴への記録を1トランザクションに含む |
| 確認（SQL Editor） | 適用SQLが返した履歴1行 `20261205000200 / org_alignment_room_activity` を確認。事後確認SQLでは5表すべて存在しRLS有効、anon/authenticated の直接SELECT不可、service_role のSELECT可、終了記録列2件、RPC 8件、migration記録1件を確認。会議・招集・非公開メモ・活動行は各0件。旧形式を含む公開テーマ65件が残存 |
| 事後確認 SQL | [supabase/manual/20261205_org_alignment_room_activity_postcheck.sql](../../supabase/manual/20261205_org_alignment_room_activity_postcheck.sql)（読み取り専用） |
| ロールバック | [supabase/manual/20261205_org_alignment_room_activity_rollback.sql](../../supabase/manual/20261205_org_alignment_room_activity_rollback.sql)。活動データや終了記録があれば停止し、実行前の退避が必要 |
| 未確認事項 | (1) DBへの適用は完了したが、アプリは未デプロイのため、認証付きUI/APIと通知の本番相当動作は未確認。(2) STAGE3/4候補は活動データ0件のため実利用フローで未確認。migration本文は共有テーマの `published_at` を更新しない。 |

---

## 変更 7: PHASE1 本番反映（2026-12-07）

| 項目 | 内容 |
|---|---|
| 対象 | `strategy_data`、`story_answers2`、`okrs`、`progress_logs`、`stage4_plan_documents` のACL・RLS・RPC（業務ACL、revision、finance guard） |
| 内容 | migration 3件を1トランザクションで適用: `20261207000000`（story_answers2_legacy_read_only）、`20261207000100`（business_acl_snapshot_rpc）、`20261208000000`（stage4_use_draft_writer_roles） |
| 実施日 | 2026-12-07 |
| 実施者 | 経営者（Supabase SQL Editor で `supabase/manual/20261207_phase1_migrations_apply.sql` を実行）。読み取り専用のポストチェックは保存済み接続情報で Claude が実行 |
| 適用先 | Supabase project `yuerkbxpivdhaikrnsar`、`main / PRODUCTION` |
| 適用 SQL | [supabase/manual/20261207_phase1_migrations_apply.sql](../../supabase/manual/20261207_phase1_migrations_apply.sql)。初回の実行は構文エラーで停止し、コメント内の `;` を `；` に変えた版を再実行して成功。3件の migration 本文と一致（コメントを除く） |
| 履歴確認 | `supabase_migrations.schema_migrations` に上記3件を確認 |
| 直前バックアップ | `precutover-20261207-20261207-173512`（暗号化、往復検証・ハッシュ一致 OK、ロールダンプ OK、エントリ 1018）。本番ダンプからの復元実証は未実施 |
| ポストチェック | `20261207_story_answers2_acl_postcheck.sql`、`20261207_phase1_business_acl_postcheck.sql`、`20261208_phase1_final_readonly_check.sql` を読み取り専用で実行。期待値と一致（anon 権限なし、authenticated は story_answers2 が SELECT のみ、strategy_data の直接 UPDATE なし、snapshot RPC は authenticated のみ実行可、PUBLIC/anon は実行不可、非idle 0、pg_cron なし） |
| 旧デモ副表 | デモ企業の旧副表1行を経営者が削除（削除前: ambiguous_empty_main_companies 1、mismatch 0。削除後: target_legacy_rows 0、ambiguous 0） |
| 部分適用の判定 | 適用前の確認（history 0、phase1 ポリシー 0、rls_private 関数 0）と、2026-07-08 スキーマダンプの照合で部分適用なしと判定 |
| 残存リスク | Data API は ON のまま。認証済み利用者は Vercel を経由せず REST・RPC で正規の書込みを行える。経営判断により受容。完全な書込み凍結は確認していない |
| 未確認事項 | (1) 本番ダンプからの復元実証。(2) 検証用企業の画面での業務データの表示確認（描画待ちの範囲では企業名を確認できず、API の RLS 読取りで代替）。(3) 旧クライアントの実画面移行 |
| 関連 | PR #39（squash merge 2d7a9fdc）、Vercel Production デプロイ success、12/06 の migration（`20261206000000`、`20261206000100`）は履歴に存在することを確認 |

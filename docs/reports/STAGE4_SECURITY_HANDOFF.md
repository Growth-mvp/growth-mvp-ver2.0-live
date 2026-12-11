# GROWTH SHIFT STAGE4 セキュリティ改修 引き継ぎ資料

更新日: 2026-12-11
状態: 実装・staging検証済み。main統合、本番DB変更、本番デプロイは未実施。

この資料は、会話履歴を参照せずにレビューと本番切替準備を進められるよう、現時点のコード、SQL、試験結果、停止条件をまとめたものです。記載のPASSは明記した環境での結果に限ります。

## 1. 改修概要

### 発端と原因

従来の `public.stage4_use_draft` は `SECURITY DEFINER` で、実行ACLに `authenticated` が含まれていました。API経由ではAI草案の署名を検証していましたが、同じJWTでSupabase Data APIのRPCを直接呼べると、APIの署名検証を通らず関数を呼び出せる可能性がありました。署名は関数内で検証されていませんでした。

### 新しい信頼境界

- `supabase/migrations/20261211000100_stage4_use_draft_service_rpc.sql` が `public.stage4_use_draft_verified` を作成し、実行権限を `service_role` のみにします。旧 `stage4_use_draft` は `PUBLIC`, `anon`, `authenticated`, `service_role` から実行権限を取り消します。
- 新RPCは会社のadmin/manager所属、対象会社・戦略・プロジェクトの一致、対象計画書のDRAFT状態・未開始状態、expectedVersion、userEditsの整合性をDBで確認します。更新は行ロックとversion条件付きUPDATEを使い、既存トリガーによる監査記録と更新者記録を維持します。
- アプリは利用者の実JWTから得たIDをRPCのactorに渡します。admin/managerの認可をAPIで確認し、DB関数も会社所属と役割を再確認します。リクエストのuser IDはactor決定に使いません。
- `service_role` はserver-only gatewayからこの草案置換RPCを呼ぶ経路に限定します。キーをブラウザ、クライアント、他のAI自律操作へ渡してはいけません。DB関数自身はHMACを検証しないため、API/gatewayと鍵の秘匿が信頼境界です。
- プレビュー署名は会社・戦略・プロジェクト、草案ハッシュ、計画書version、有効期限を含みます。生成前後に計画書versionを読み直し、生成中に変われば署名を発行せず409を返します。APIとgatewayの双方がexpectedVersionとの一致を検証し、DB側のversion競合制御も維持します。versionを持たない旧形式トークンは拒否されます。
- ownerRoleは既存Zodスキーマどおり必須の文字列・1〜40文字と明記し、プロンプトの空文字例を有効な役割名に変更しました。JSON例の他のスキーマ不整合も合わせ、Zodによる出力・計画内容の検証は維持しています。不正値の自動補完や自動修復は導入していません。

### 変更ファイル

- `.gitignore`
- `components/okr/execution-plan/RegenPanel.test.tsx`
- `components/okr/execution-plan/RegenPanel.tsx`
- `components/okr/execution-plan/Stage3ReadPanel.tsx`
- `lib/operationKnowledge/operations.ts`（画面変更後のSTAGE4参照行と既存STAGE6参照行の更新）
- `lib/stage4/plan/generate.test.ts`
- `lib/stage4/plan/generate.ts`
- `lib/stage4/plan/planApi.test.ts`
- `lib/stage4/plan/planApi.ts`
- `lib/stage4/plan/planClient.test.ts`
- `lib/stage4/plan/planClient.ts`
- `lib/stage4/plan/planDocumentSql.test.ts`
- `lib/stage4/plan/planGatewaySupabase.test.ts`
- `lib/stage4/plan/planGatewaySupabase.ts`
- `lib/stage4/plan/planGenerate.test.ts`
- `lib/stage4/plan/planGenerate.ts`
- `lib/stage4/plan/planService.ts`
- `lib/stage4/plan/planTransitions.ts`
- `lib/stage4/plan/previewToken.test.ts`
- `lib/stage4/plan/previewToken.ts`
- `lib/stage4/plan/prompt.ts`
- `lib/stage4/plan/referenceRepairGenerate.test.ts`
- `lib/stage4/plan/serverWiring.ts`
- `lib/stage4/plan/stage4Flow.integration.test.ts`
- `scripts/prepare-stage4-preview-inputs.mjs`
- `scripts/prepare-stage4-staging-fixtures.mjs`
- `scripts/run-stage4-final-live-tests.mjs`
- `supabase/manual/20261211_stage4_rpc_release_precheck.sql`
- `supabase/manual/20261211_stage4_staging_apply.sql`（growth-staging専用。productionへ適用禁止）
- `supabase/manual/20261211_stage4_staging_apply.test.ts`
- `supabase/manual/20261211_stage4_staging_apply_precheck.sql`（growth-staging専用）
- `supabase/manual/20261211_stage4_staging_function_body_diagnostics.sql`（読み取り専用）
- `supabase/manual/20261211_stage4_staging_inventory.sql`（読み取り専用）
- `supabase/manual/20261211_stage4_staging_setup_runbook.md`
- `supabase/migrations/20261211000100_stage4_use_draft_service_rpc.sql`（本番向けのリリースmigration候補）
- `supabase/migrations/20261211000100_stage4_use_draft_service_rpc.test.ts`
- `docs/reports/STAGE4_SECURITY_HANDOFF.md`

`.stage4-test-runs/` のmanifest、暗号化資格情報、生成結果、OpenAI応答、JWT、パスワード、APIキーはGit管理外です。引き継ぎ前に `git status` と `git ls-files` で再確認してください。

## 2. Git・PR・ローカル取り込み

- 開発開始時点の最新main SHA: `121adf19992f39c04816343d36869d4c9c2e3b8e`
- 開発開始時点の `origin/main` と作業ブランチのmerge-baseは一致。mainとの差分・競合はありませんでした。
- ブランチ: `security/stage4-use-draft-rpc-hardening`
- 実装コミット: `bcab0a0932695ad24addf427b5df446f1fe2b41a`
- Draft PR: #79 — https://github.com/Growth-mvp/growth-mvp-ver2.0-live/pull/79
- この資料を追加した後の最終ブランチSHAは、push後に `git rev-parse HEAD` とPRのhead SHAで確定してください。SHAを自己参照する文書には固定値を埋め込めないため、上記は実装コミットとして記録しています。
- GitHubはPR作成直後に `mergeable=false` を返しましたが、PR情報を再取得した最終確認では `mergeable=true` です。base SHAは引き続き上記main SHAです。Claude Codeは統合作業の直前にも最新main・PR状態を再取得してください。マージはしないでください。

別のローカル環境への取り込み:

```bash
git fetch origin main
git fetch origin security/stage4-use-draft-rpc-hardening
git switch --track origin/security/stage4-use-draft-rpc-hardening
git status --short
git diff --check
```

すでに同名ブランチがある場合は上書きせず、`git status` とローカル差分を確認してから作業してください。mainへ統合する前に、`git fetch origin main` の後で `git diff origin/main...origin/security/stage4-use-draft-rpc-hardening`、PRの競合状態、レビュー結果を確認します。

## 3. 検証結果と限界

### ローカル

- 全体Jest: 673 suites passed / 701 total、8,616 tests passed、103 skipped、2 todo。skip/todoは合格扱いではありません。
- `npm run type-check`: PASS。
- `npm run build`: PASS。Next build自身は型検証をskipする構成のため、型チェックは別途実行済みです。
- セキュリティ署名、version、旧トークン、改ざん、操作ユーザー、ownerRoleプロンプトとスキーマ例、STAGE4関連回帰を含みます。

### growth-staging実環境

テスト実行ID: `20261211-af41b94a-6093-46b8-8c27-e397323aebf6`。実Supabase Auth JWT、growth-staging Data API、修正ブランチのローカルサーバーを使いました。productionへは接続していません。

| # | 項目 | 結果 |
|---:|---|---|
| 1 | adminの署名付き草案反映 | PASS |
| 2 | managerの署名付き草案反映 | PASS |
| 3 | 新RPCの正常実行（正規API経由） | PASS |
| 4 | version・updated_by・監査actor整合 | PASS |
| 5 | 署名なし拒否 | PASS |
| 6 | 不正署名拒否 | PASS |
| 7 | 署名後の草案改ざん拒否 | PASS |
| 8 | member・他社・未所属の権限外操作拒否 | PASS |
| 9 | user/actor ID偽装無効化 | PASS |
| 10 | 古いversion拒否 | PASS |
| 11 | 同一version同時更新は1件のみ成功 | PASS |
| 12 | 拒否後の計画書・監査履歴不変 | PASS |
| 13 | 古い署名に最新expectedVersionを指定 | PASS |
| 14 | versionなし旧形式トークン | PASS |
| 15 | リクエストのuserEdits追加が保存内容に影響しない | PASS |

テストハーネスの初回判定では、#13・#14を誤った応答フィールド名でFAILと記録しました。実際のHTTP 409応答は `status: PREVIEW_EXPIRED` で、データと監査履歴は不変でした。ハーネスを修正し、保存済みの応答・状態証跡に基づきPASSと再評価しています。修正後コードは将来の実行で同じAPI応答を正しく判定します。

拒否・正常反映はmanifestに記録された架空計画書だけを対象にしています。admin/managerの正常反映とB社の同時更新では、架空計画書version・監査イベントが意図どおり更新されました。既存顧客行への試験はしていません。

### 実OpenAIと生成品質

実OpenAIプレビュー3回、全て1回のAPI呼び出しで正常応答し、既存Zodスキーマと計画検証を通過しました。これは架空stagingデータによる小標本であり、顧客環境の品質保証ではありません。`config/models.json` のStructured Outputs/JSON mode設定は変更しておらず、現行モデル別名の対応も未確認です。

### 未検証・留保

- production DBへの接続、migration適用、本番アプリの動作は未実施。
- `strategy_data.revision` は署名claimに含まれず、生成後から適用前に元戦略が変わったケースの原子的拒否は未検証・未実装。
- growth-stagingのguard/audit関数について、重要条件はPASSした一方、改行CRを含む本文MD5完全一致はMISMATCHのままです。意味差分は確認されていないものの、ハッシュ完全一致とは報告しないでください。
- 顧客データを用いた生成品質、負荷、耐障害性は未検証。
- stagingの架空データと補完済み戦略は残っています。削除していません。
- Cloud Environmentのstaging専用秘密変数と検証用OpenAI APIキーは後処理していません。値はこの資料・GitHub・PRへ記載していません。

## 4. 本番適用前の必須確認

### 本番SQLファイル

- 読み取り専用事前確認: `supabase/manual/20261211_stage4_rpc_release_precheck.sql`
- 本番向けmigration候補: `supabase/migrations/20261211000100_stage4_use_draft_service_rpc.sql`
- staging専用整備SQL: `supabase/manual/20261211_stage4_staging_apply.sql`。**本番に適用してはいけません。**
- staging事前確認/関数診断: `supabase/manual/20261211_stage4_staging_apply_precheck.sql`, `supabase/manual/20261211_stage4_staging_function_body_diagnostics.sql`, `supabase/manual/20261211_stage4_staging_inventory.sql`。productionへの攻撃試験や書込みSQLではありません。

本番事前SQLはカタログ定義・ACL・依存関係・trigger本文を読み取ります。`pg_get_functiondef` の出力全体をログ、チケット、PRへ貼らず、必要な差分とPASS/FAILのみを記録してください。出力に想定外の鍵・機密定数があれば、報告せず停止して取り扱いを見直してください。

本番既知情報は、migration実行前の2026-12-11取得値です。旧 `stage4_use_draft` はauthenticated EXECUTEあり・service_role EXECUTEなし、署名検証なし。関数・ACL・triggerは適用直前に必ず再確認し、古い取得結果を現在値として扱わないでください。

### バックアップ

本番GROWTHのバックアップをSupabase Dashboardの対象プロジェクトで確認し、適用直前の時刻、種別、完了状態、保持期限、復元可能性を記録します。stagingで確認した2026-12-11 13:01 JSTのphysical backupはstagingのものであり、本番バックアップの証拠ではありません。復元機能・対象範囲が不明なら停止してください。必要なら専用の隔離プロジェクトで復元手順を確認しますが、新規環境・追加課金は別途承認が必要です。

このmigrationはデータ移行ではなく関数とACLの変更です。バックアップ復元はmigrationだけを戻す操作ではなく、復元時点以降の本番更新を巻き戻す可能性があります。障害時に安易に本番へ復元せず、まず機能を停止して原因調査・前進修正を優先してください。

### 推奨切替順序と停止条件

**メンテナンス措置が必要です。** DB migrationは旧RPCの権限を取り消してから新アプリに切り替えるため、旧アプリが旧RPCを使う時間帯はSTAGE4草案反映が失敗します。新アプリを先に出すと新RPCが存在する前に失敗します。SupabaseとVercelの変更を原子的にはできないので、短時間の草案反映停止を計画してください。

1. PRをレビューし、最新mainとの差分・競合、必要なCI、最終コミットを確認する。承認とmain統合は別手続き。
2. 本番バックアップが完了・復元可能であることを確認する。
3. `20261211_stage4_rpc_release_precheck.sql` をproduction SQL Editorで読み取り専用実行する。対象テーブルowner、RLS、既存trigger本文、旧RPC定義、ACL、依存関係がmigration前提と一致しなければ停止する。
4. STAGE4草案反映をメンテナンス/無効状態にする。旧アプリから旧RPCを呼ぶ経路を止めたことを確認する。
5. 本番向けmigration `supabase/migrations/20261211000100_stage4_use_draft_service_rpc.sql` を一度だけ適用する。これはtransactionで定義・ACL変更を行います。エラー時は次へ進まず、状態を読み取り専用SQLで確認する。
6. 同じrelease precheck SQLを再実行する。新RPCのowner/search_path/SECURITY DEFINERとACL、旧RPC全API roleのEXECUTE不可、`stage4_plan_documents` ownerとの契約、trigger/RLS保持を確認する。全項目が期待値でなければ停止し、アプリを有効にしない。
7. 変更されたアプリケーションをデプロイする。サーバー専用のSupabase service keyを必要なproduction環境変数として登録し、NEXT_PUBLIC変数やブラウザに露出していないことを確認する。
8. デプロイ先の版・health、APIの認証/権限拒否、署名のversion結合を確認する。productionでデータを書き込むsmoke testは、承認済みの架空カナリア会社・ユーザー・計画書が用意されている場合に限る。顧客行を使った試験はしない。
9. 正常性を確認した後にメンテナンス解除。最初の一定時間はAPIエラー、権限拒否、version競合、監査イベントを監視する。

以下で停止してください: バックアップが不明/失敗、事前SQLとmigration前提の不一致、テーブルownerがpostgresでない、既存trigger/function本文・ACLに予期しない差、migration途中エラー、postcheck不合格、新RPCがPostgRESTに見えない、service keyの公開設定、maintenance不可、アプリデプロイ失敗、監査actor/version不整合、顧客データへの試験が必要になる状況。Supabase APIが新RPCを認識しない場合はmigrationを再適用せず、schema cacheの状態を調査してください。

### 切り戻し

- transaction内でmigrationが失敗して未commitなら、状態を読み取り専用で確認して停止します。無条件に全SQLを再実行しません。
- migration commit後にアプリ障害が起きた場合、STAGE4草案反映を無効のまま保ち、修正版を前進デプロイしてください。
- **旧 `stage4_use_draft` にauthenticated実行権限を再付与してはいけません。** 旧アプリへ戻すとその機能は失敗する可能性がありますが、脆弱な直接RPC経路を再開するより、機能停止を維持して復旧してください。
- DBを戻す必要がある場合も、旧ACLの再付与を含まないレビュー済みの補償migrationだけを使います。バックアップの本番in-place復元は、更新喪失を評価し、事業責任者の明示承認がある場合に限定します。

## 5. 残存課題

1. **strategy_data.revisionの署名と原子的照合**: previewで参照した戦略が生成中/適用前に変わると古い前提の案が残る可能性があります。確実な拒否にはRPCでrevisionを照合するmigrationが必要です。影響と仕様を決め、別レビュー・承認の後に実装してください。
2. **Structured Outputs**: 現行モデル別名のAPI対応と、既存Zod検証・生成品質への影響を確認後に検討してください。未確認のまま設定を有効化しないこと。
3. **AI生成品質**: 今回は架空stagingデータによる3生成のみ成功。顧客環境の継続評価は別途必要です。
4. **function body hash**: staging関数本文の完全一致MD5は改行差原因が未確定で、MISMATCH留保です。期待値を実DBに合わせて更新せず、正規化した意味比較と期待ソースを再確認してください。
5. **staging試験データ**: 架空企業・ユーザー・戦略・計画書および追加したSWOT入力が残っています。削除しないでください。後処理はmanifestのIDを再照合し、別承認を得たスコープ限定手順で実施します。
6. **Cloud Environment秘密変数・検証用OpenAI key**: 後処理未実施です。環境管理者がrevision 8のstaging専用service key、資格情報暗号化key、preview secret、検証OpenAI keyを確認し、不要な設定を削除・ローテーションしてください。値をチャット、PR、Git、ログへ出さないでください。

## 6. Claude Codeが最初に行う作業

1. この資料、Draft PR #79、ブランチのstatusを読む。
2. `git fetch origin main` 後、main SHAとPR head SHA、競合状態、ブランチ上の変更を再確認する。ローカル未コミット変更があれば上書きしない。
3. PRのCI/reviewとsecurity scanを確認し、secret scanが無い場合は追加実行する。skip/todoをPASSに数えない。
4. production SQLはまずread-only precheckだけを実施する。バックアップとメンテナンス計画を確認するまでmigrationを適用しない。
5. 本番DB変更、main統合、デプロイは事業責任者が指定した承認経路に従い、各段階で停止条件を評価する。

この引き継ぎ資料は、承認や本番変更そのものを行う指示ではありません。ここにないproduction状態を推測で補わず、未確認は未確認として扱ってください。

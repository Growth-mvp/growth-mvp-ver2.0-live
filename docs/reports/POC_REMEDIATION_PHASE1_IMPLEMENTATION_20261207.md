# GROWTH SHIFT PHASE1 最終検証・本番移行準備

更新日: 2026-12-07
今回確認した作業開始HEAD: `753859f56bf3c5430ca246c21d0cdbefa0564770`
作業ブランチ: `codex/poc-phase1-bc-20261207`
本番migration適用、main merge、production deploy: **未実施**。answers2の読み取り集計と、デモ企業の旧副表1行の削除は経営者がSupabase SQL Editorで実行済み（下記「経営判断」参照）。

## 経営判断（2026-12-07、正式記録・本節を優先）

1. 判定は2段階とする。
   - 本番切替開始の可否: 隔離検証、コードレビュー、ビルド、本番事前確認、バックアップ、メンテナンス準備に基づく。切替開始は条件付き一括承認により承認済み。
   - PHASE1最終合格: 本番migration適用後の実画面検証（本番上の既存検証用企業でのsmoke test。実Auth・実ブラウザ）に基づく。
2. 未検証のP0は合格扱いしない。サービス再開前の必須検証項目とする。
3. 検証用企業: 「PHASE52B2検証用」（削除しない）、company_id `f8563201-a0e0-4579-9965-2fb55819cdf2`。管理者・管理職・一般社員の3アカウントは、パスワード再設定・ログイン・管理者MFA再登録まで完了。認証情報は `%USERPROFILE%\.growth-verify\accounts.json`（内容は記録しない）。新規の隔離Supabaseプロジェクトは構築しない。実顧客企業への書込みは禁止。
4. 書込み制御: PoC企業は1社のため、計画的な利用停止とVercelのアクセス制限を組み合わせる。Data API再開後の認証済み利用者による正規REST・RPC書込みの残存リスクは受容する。完全な書込み凍結は検証済みとは記録しない。
5. 以下の「不合格・保留」は、2026-12-07 14:17時点の隔離検証の記録である。実Auth・実ブラウザ試験が未実施であるという意味で、上記2段階判定に置き換える。

## 判定（検証記録）

**隔離検証時点の判定: 本番反映は保留（経営判断により上記2段階で扱う）。** 監査ID01・03の実装と隔離PostgreSQL/PostgRESTでの重要な権限・revision検証は確認した。今回、Supabase公式仕様に沿うData API停止を切替案として整理したが、実プロジェクトでの設定確認・実操作はしていない。Supabase Authを含む隔離環境、実画面、実企業answers2件数、本番相当Vercel制御と復旧経路は未検証である。

## 監査ID別の最終状況

| ID | 状況 | 確認済み | 未確認・残作業 |
|---|---|---|---|
| 01 保存基盤 | 実装済み、隔離PostgreSQL/PostgRESTで一部合格 | 全体保存・担当部門部分保存は期待revision必須のRPCを利用。authenticatedのstrategy_data直接UPDATEはテーブル権限・列権限とも拒否。旧形式相当PATCHはPostgRESTで403。古いrevisionはPT409。2つの同時RPCで1つが200、もう1つが409となりrevisionは1度だけ進んだ。 | 実ブラウザの旧tab、同一項目/異なる項目編集のUI状態保持、自動保存・手動保存・AI承認の実画面横断、実Supabase接続を含む試験は未実施。 |
| 03 業務別権限制御 | 実装済み、隔離DBで合成ロール試験済み | strategy_data、okrs、stage4_plan_documents、story_answers2、progress_logsにDB制御を追加。RPCは認証・所属・role・company/strategy・revisionを検証。service_roleの既存テーブル/列実効ACLはmigration内で前後比較。Storeは全体/部分保存RPCに接続。合成DBの2企業×admin/manager/member試験結果は前回実装報告の記録を維持。 | 実Supabase Auth/JWT、ブラウザ経由の2企業×3ロール、manager複数部門の実機、全service_role APIの本番相当統合は未実施。 |
| 04 失敗時復元 | 部分合格 | 保存競合・revision guard・局所データ保護のJestが成功。競合時のPT409と一方のみcommitされることをPostgRESTで確認。 | 実画面で保存失敗後に後続編集が保持されること、実APIの復旧導線は未確認。 |
| 08 answers2 | 保護実装済み。本番のデモ企業の旧副表1行を経営者が削除済み | answers2集計SQLを追加。`[]`と旧副表データの曖昧さを意図的削除とみなさず、ガードtriggerが変更をPT409で拒否。副表の直接UPDATEはPostgRESTで403。migrationはanswers本文を読まず、answers12を変更しない。 | 削除前（経営者がSQL Editorで実行）: ambiguous_empty_main_companies 1、mismatch_companies 0。削除後: target_legacy_rows 0、ambiguous_companies 0。削除対象はデモ企業の旧副表1行のみ。旧クライアントの実画面移行は未確認。 |

## 保存経路・コードレビュー

- 全体strategy保存は`save_strategy_data_snapshot`、Stage5の担当実績/進捗は`save_strategy_departments_snapshot`へ接続する。保存時は期待revision、行ロック、企業/戦略照合、メンバー所属/担当scopeを確認する。
- Stage5の担当KPI/KR実績・進捗は、担当者・開始状態・安定IDを検証する部分RPCを通す。PostgREST隔離環境ではmemberの合成部分保存が200で保存されrevisionが進んだ。
- Finance guardを同居させたPostgreSQL 15で、manager snapshot RPCから財務実績を直接変更しようとすると`42501 stage5_finance_actuals_require_api`で拒否された。専用finance APIの所属・manager・revision認可はroute Jestで確認。実Supabase service-role経路の接続試験は未実施。
- `okrs`、正式計画書、progress_logsのrestrictive policyとtriggerを維持。answers2副表はauthenticated read-onlyとし、変更は正本のrevisioned snapshot経路に限定する。
- 既存の停止済み施策への実績登録判定をfail-closedに修正した。停止月が欠落/不正、または停止月より後の実績は部分RPCで拒否する。
- AI Stage2承認APIの既存admin/bearer/revision guard、AI log editの本人・所属検査は既存コードと関連Jestで確認。新しい保存RPCを使ったAI実画面操作は未確認。

## 実DB・PostgREST・並行保存

使い捨てPostgreSQL 15.20とPostgREST 12.2.12をinternal Docker network内に起動し、合成2社・合成ユーザー・fake JWTのみを使用した。実Supabase Authや顧客データは使っていない。

| 検証 | 結果 |
|---|---|
| 未認証REST読取 | 401 |
| member認証REST読取 | RLSで所属企業の行だけを返した |
| member担当実績/進捗RPC | 200。revision更新を確認 |
| 古いrevisionのRPC | 409 / `PT409` |
| strategy_data旧式直接PATCH | 403。実効authenticated table UPDATEと全列UPDATEはfalse |
| story_answers2直接PATCH | 403。authenticated UPDATE table/column権限なし |
| 同じrevisionから2つの並行partial RPC | 200と409が各1件。revisionは2から3へ1度だけ進んだ |
| manager snapshotでのfinance actual変更 | 42501 finance guard拒否、transaction rollback |
| RPC EXECUTE grant障害の復旧 | grantを外すと403、限定forward recovery後はRPCが動作し古いrevisionで409。直接table PATCHは引き続き403 |
| migration pre/postcheckとanswers2件数SQL | PostgreSQL 15で実行成功。SQLはread-only transaction内でrollback |

PostgreSQL単体/PostgRESTの結果を、Supabase、ブラウザ、実企業の結果とはみなさない。

## テスト・型チェック

- Strategy Store: 23 suites / 235 tests passed。
- Save revision guard、Stage5 finance API、AI log edit: 3 suites / 20 tests passed。
- Stage2 AI PGlite: 10 passed、1 skipped。skipはモデル接続を要する既存ケース。
- Stage4 lifecycle、Stage5 progress/finance authorization、answers2 authority、Stage6 persistence、organization alignment関連: 6 suites / 53 tests passed。
- Department mergeとanswers2 migration tests: 2 suites / 23 tests passed。
- TypeScript: 59 diagnostics、exit 1。未変更mainのbaseline 59件と比較し、ファイル/行/診断は同一。1件の型union表示順のみ異なる。新規診断なし。
- `git diff --check`: 今回の報告/手順/SQL更新後に成功。
- 既存21失敗テストのmain baseline比較は前回記録どおりmainと同一。今回の変更はSQL/manual/reportのみのため再比較していない。

## 今回の切替方式確認

Supabase公式ドキュメントではDashboardのIntegrations → Data APIにあるEnable Data APIをオフにすると、自動生成REST APIが権限/RLSにかかわらず停止する。これは旧ブラウザタブのPostgREST直接書込み、通常のsupabase-js REST/RPC呼出しを一括で止める最も簡潔な候補であり、読取りも停止する。Supabase SQL EditorはDB管理経路として利用する想定だが、対象プロジェクトでData API停止中にSQL Editorからmigrationできることは未確認なので、事前に設定画面・運用権限を確認する。

`default_transaction_read_only`によるDB/role設定は書込み停止方法として採用しない。Supabaseのmigration/read-only KBはこれをsoft settingとして説明し、既存接続やPostgRESTの明示的read-write transactionを停止できない。隔離PostgREST試験でも同設定だけでは書込みが通った。Vercel Project Pauseは本番利用者に503を返す選択肢だが、現在のVercel契約、production Deployment Protection、停止中のdeploy可否、Cron Jobs設定は未確認。Data API停止は直接DB接続、pg_cron、外部workerを停止しないため、別途確認・停止が必要。

Data APIを再開した後のproduction smoke中に、Vercelの画面保護だけでSupabaseの直接REST呼出しを全員から遮断することはできない。従って厳密な「全一般利用者の書込み停止を維持したまま本番Data API上でsmoke」は現構成では検証できていない。安全な簡素案は、Data API停止中にmigration・matching app反映を行い、Auth/ブラウザsmokeは合成データの隔離Supabaseで完了させ、postcheck合格後Data APIを戻してVercel gateを解除する同一リリース手順である。これでも実DBへの限定smokeを必須とする場合は、別途実証済みのDB側operator allowlistが必要であり、今回は追加実装していない。

公式資料: [Supabase API security](https://supabase.com/docs/guides/api/securing-your-api)、[Supabase read-only/write freeze KB](https://supabase.com/kb/troubleshooting/putting-a-project-in-read-only-mode-or-freezing-writes-during-a-migration-b5a2c7)、[Vercel project management](https://vercel.com/docs/projects/managing-projects)、[Vercel project settings/Cron Jobs](https://vercel.com/docs/project-configuration/project-settings)。プロジェクト契約・設定は確認できていないため、公式一般仕様を対象環境の確認済み事実とは扱わない。

## 本番適用前SQL

- [Business ACL precheck](../../supabase/manual/20261207_phase1_business_acl_precheck.sql): 実効テーブル/列権限、明示ACL、RLS policy、trigger、RPC EXECUTE/search_pathを確認。業務rowやJSONを読まない。
- [answers2 aggregate counts](../../supabase/manual/20261207_phase1_answers2_counts_readonly.sql): NULL/空/非空、legacy件数、曖昧・一致・不一致を集計し、会社IDと回答本文を返さない。
- [Business ACL postcheck](../../supabase/manual/20261207_phase1_business_acl_postcheck.sql) と既存[answers2 postcheck](../../supabase/manual/20261207_story_answers2_acl_postcheck.sql): migration前後の実効権限・policy・function grantsを比較する。
- [Preflight summary](../../supabase/manual/20261207_phase1_preflight_summary_readonly.sql): RLS/owner/ACL/triggerの概要、非idle app transaction件数、pg_cron件数を出力。顧客JSONやSQL本文は返さない。PostgreSQL 15 synthetic test DBで実行成功。本番未実行。
- [Business ACL precheck](../../supabase/manual/20261207_phase1_business_acl_precheck.sql)、[answers2 ACL precheck](../../supabase/manual/20261207_story_answers2_acl_precheck.sql)、[OKR emergency ACL precheck](../../supabase/manual/20261207_okrs_acl_emergency_precheck.sql): 個別の詳細確認。OKR emergency apply/rollbackはこのPHASE1 migrationとは別工程。
- [PT409 precheck](../../supabase/manual/20261206_pt409_precheck.sql) と[finance guard precheck](../../supabase/manual/20261206_stage5_finance_guard_precheck.sql): revision/財務実績保護の確認。
- [Cutover runbook](../../supabase/manual/20261207_phase1_production_cutover_runbook.md): Data API停止、Vercel gate、実施前条件、migration順、復旧を記載。
- [Forward recovery SQL](../../supabase/manual/20261207_phase1_forward_recovery.sql): RPC EXECUTEのみをauthenticatedへ復旧。strategy_data直接UPDATEやanswers2 writesは復活させない。

### 本番反映順

1. 本番read-only precheckとanswers2集計を実行・照合。曖昧/不一致件数は解決済み移行キューがない限り停止条件とする。
2. Supabase DashboardでData API停止が利用可能か確認。Vercel gate、Vercel Cron、外部worker、pg_cronも棚卸しする。
3. メンテナンス告知後、Vercel gateを有効化し、Supabase Data APIをオフにする。direct DB/background writerを止め、active API transactionが0になるまで待つ。
4. `20261207000000_story_answers2_legacy_read_only.sql`を適用し、answers2 ACL/countを確認。
5. `20261207000100_business_acl_snapshot_rpc.sql`を適用し、business ACL、PT409、revision、finance guardを再確認。
6. 一致するbranch buildをgate中にdeploy。実ブラウザ/Authの事前smokeは合成データの専用Supabaseで実施する。
7. 全postcheckと隔離smoke合格後にData APIを再有効化しVercel gateを解除する。Data API再有効後は直接RESTも公開されるため、厳密な全体書込み停止下での本番smokeとは言わない。
8. okrs緊急ACL runbookは別工程・別precheckで扱う。

`ALTER ROLE/DATABASE ... default_transaction_read_only=on`は隔離PostgRESTで書込みを止められなかったため、メンテナンス手順に採用しない。実プロジェクトでData API toggleを見つけて操作できるか、SQL Editorが停止中に使えるか、Vercel側でproduction gateをどう設定するかが未確認。これらのうちData API停止が利用できない場合は本番切替を保留する。

## 障害時の復旧

migration後にアプリ側障害が起きても旧bundleへ戻さない。maintenance gateを維持し、ACLを安全な状態で保持したまま、対応RPC/アプリをforward-fixして再deployする。単純なdown migrationや危険な直接UPDATE GRANT復活は行わない。RPCのEXECUTE権限のみが欠落している場合は、関数owner、SECURITY DEFINER、固定search_path、直接ACL、対応app buildを確認後にforward recovery SQLを実行し、postcheckとsmoke testを再実施する。手順は隔離PostgreSQL/PostgRESTで権限欠落→403→限定grant復旧→stale RPC 409を確認した。全体migrationのdown/旧app互換復旧は用意・検証していない。

## 残存P0/P1・本番可否

本番切替開始は承認済み。以下のP0・P1は、サービス再開前または本番migration適用後の必須検証として扱い、合格扱いしない。

- **P0:** 実Supabase Auth/PostgREST構成と実ブラウザによる保存・権限・旧tab・二人二session・AI/通常操作の横断試験が未実施。
- **P0:** 本番相当gatewayで全write pathを一時停止し、migration後に解除する運用制御を検証できていない。
- **P1:** 実企業answers2件数・曖昧/不一致データは未確認。本番read-only precheckが必要。
- **P1:** manager複数部門、専用service_role finance API、Stage1〜6とすり合わせルームの実画面回帰は未確認。

実画面検証には、顧客・本番秘密情報から分離されたSupabase Auth環境、PostgreSQL schema/migrations、2企業×admin/manager/memberの合成ユーザー、2ユーザー×2 browser sessions、隔離AI接続先が必要。今回はSupabase CLI v3.5.0でFull Supabase local stack起動を試みたが、Docker overlayの空きが不足して大きなSupabase DB imageを取得できなかった。experimental native起動はCLI ownerが設定先に指定したSUPABASE_HOMEではなく、書込み不可の`/home/agent/.supabase`へ書き込もうとして失敗した。既存の隔離PostgreSQL/PostgRESTコンテナは維持し、顧客データ・本番変数は使用していない。従って今回もAuth/ブラウザ検証は未実施であり、環境確保が残る。

2026-12-07の経営判断により、上記の「専用Supabase test project」「ローカル環境の用意」の依頼は取り下げる。実画面検証は本番上の検証用企業でのsmoke testで行う。

経営者が実施する管理画面操作（順序どおり）:
1. Vercel: Deployment Protection を All Deployments に変更し、本番がログイン画面で保護されることを確認する。検証用のバイパス方法を設定する。
2. 利用者へ、メンテナンス開始時刻と停止を告知する。
3. Supabase Dashboard → Integrations → Data API で Enable Data API をオフにする。
4. 排出確認とバックアップの後、SQL Editorで migration 3件を順次実行する（runbook「最新の経営判断」の順序を参照）。

Vercel の現在の設定（経営者確認済み）: Hobby、Vercel Authentication ON、Standard Protection、Password Protection OFF、Trusted IPs OFF。

## 最終業務検証（2026-12-07、本番・検証用企業のみ）

### 実施した検証（本番、保存済み接続・ユーザーJWT）

| 項目 | 結果 |
|---|---|
| 全体保存（admin、期待revision一致） | 合格。revision 76→77、読み戻しでDBと一致 |
| 旧revisionによる全体保存 | 合格。PT409、DBは変更されず（データ保全） |
| 2セッションの同時全体保存（同一revision） | 合格。成功1・PT409 1、最終値は成功側と一致 |
| 一般社員による全体保存 | 合格。42501（strategy_write_role_required）、DB不変 |
| 財務実績を含む全体保存（財務ガード） | 合格。42501（stage5_finance_actuals_require_api）、DB不変 |
| 担当外施策への一般社員の部分保存 | 合格。42501（member_strategy_patch_forbidden）、DB不変 |
| 担当施策への一般社員の部分保存（非KPI項目） | 拒否（42501）。担当者の実績登録（KPI）の検証は未実施（担当施策にKPIがないため） |
| 財務API：一般社員 | 合格。403 |
| 財務API：管理職、古い期待キー | 合格。409（actual-conflict）、DB不変 |
| 画面経由の保存（全体保存・部分保存、STAGE2〜6） | 未実施 |
| 保存失敗時の入力保持（画面） | 未実施 |
| 旧タブ（画面）による競合処理 | 未実施（RPCレベルのPT409は上記の通り確認済み） |
| 保存後の再読込と本番DBの一致 | RPCの読み戻しで確認。画面での再読込は未実施 |
| AI承認付き保存 | 未実施 |
| 担当者によるKPI実績登録（OKR行あり / なし） | 未実施 |
| STAGE4 財務項目編集 | 未実施 |
| STAGE5 実績登録（CAPEX・KPI） | 未実施（財務APIの競合拒否のみ） |
| STAGE6 借入条件編集・保存 | 未実施 |
| 本番DBの復元試験 | 未実施（仕様どおり） |

検証後、業務データ（部門・施策・mission）はベースラインと完全一致。revisionは76から80へ進んだ（書込みの成功4回）。検証で変更した内容は `DB_CHANGE_HISTORY.md` に記録。

### 分離試験
別企業への書込みを伴う分離試験は行わず、既存の隔離PostgreSQL/PostgRESTでの証跡（2企業×3ロール）を使用する。

### 判定

**PHASE1の最終合格: 未合格（保留）。**

- 合格した項目は、保存の競合（PT409）、同時更新、ロール・財務ガード、財務API、データ保全（RPC層）。
- 必須の画面検証（STAGE2〜6の保存、保存失敗時の入力保持、旧タブ、再読込）と、AI承認付き保存、担当者のKPI実績登録（OKR行あり・なし）、STAGE4/5/6の画面操作は未実施。経営判断に基づき、未実施の必須検証は合格扱いにしない。
- 本番サービスは公開状態で正常（通常アクセス200）。
- 残りの検証は、画面の操作経路（STAGE2〜6とAI承認）の特定と、KPIを持つ担当施策の準備を要する。

## 実画面検証（2026-12-07、本番・検証用企業、admin）

| 項目 | 結果 |
|---|---|
| STAGE2 全体保存（ビジョン欄） | 合格。保存RPC 200、DBと再読込で一致（revision 83→84） |
| STAGE2 保存失敗時の入力保持 | 合格。注入した500で「保存に失敗」表示、入力は保持、DBは不変 |
| STAGE2 失敗後の再読込 | 合格。直近の保存値を表示し、失敗時の入力は保存扱いにならない |
| 旧タブ：別項目を編集した古いタブ | 合格。古いタブは一度PT409で拒否され、最新を読み直して自動再試行し、両方の変更が反映（DBで確認） |
| 旧タブ：同一項目を編集した古いタブ | 合格（上書きなし）。保存は拒否され、「保存に失敗」表示、入力は保持、DBは先に保存された値のまま。競合の理由を示す専用の表示はない |
| STAGE2 編集権限 | 仕様どおり。STAGE2の編集はadminのみ（managerは閲覧専用） |
| STAGE3〜6、AI承認付き保存、担当者のKPI実績登録（OKR行あり・なし）、STAGE4財務編集、STAGE5実績登録 | 未実施 |
| STAGE6 財務入力 | 未完了。入力欄が画面上で値を受け付けない状態を解消できていない（原因未特定） |

検証で変更した内容は元に戻した（STAGE2のビジョンは空欄に復元、ミッションは検証前の値と一致）。revisionは76から94へ進んだ（成功した保存の回数分）。

### 見つかった点（PHASE1の目的とは別の既存挙動、未修正）
1. 既存の値を画面で空欄にして全体保存しても保存されない（保存時に空の値を除外する挙動）。利用者が文章を消せないため、仕様の確認が必要。
2. 同一項目の競合時、「保存に失敗」としか表示されない。競合であることと、再読込の案内を明示する表示が望ましい。

### 判定
**PHASE1の最終合格: 未合格（保留）。** STAGE3〜6、AI承認付き保存、KPI実績登録（OKR行あり・なし）、STAGE4・5・6の画面操作が未検証。合格条件を満たすには、これらの検証と、上記2点の扱いの決定が必要。

## 修正と再検証（2026-12-07）

| 項目 | 結果 |
|---|---|
| ① 既存の文章を空欄にして保存 | 修正（PR #43）。本番で確認: 空欄の保存が反映され、再読込でも空。未入力の項目は空値として送らない |
| ② 同一項目の競合表示 | 修正（PR #43、表示判定は PR #44）。本番で確認: 「他のユーザーが同じ項目を更新しました。最新の内容を確認してから、もう一度保存してください。」を表示、入力は保持、DB は先に保存された値 |
| ③ STAGE6 入力欄が値を受け付けない | 原因未特定。引き継ぎ: docs/handoffs/PHASE1_FINAL_HANDOFF_20261207.md |
| ④ STAGE3〜6、AI承認付き保存、担当者のKPI実績登録（OKR行あり・なし） | 未実施 |

判定は引き続き未合格（保留）。残りは引き継ぎ文書の「次の作業」に従う。

## 最終判定と経営者による手動確認

**PHASE1の手動確認への切替時点の判定は「本番反映済み・残存業務検証あり」。** 未検証項目は合格に含めず、PHASE2以降の開発は進める。上記の保留判定は当時の記録。自動ブラウザ検証を終了し、以下を経営者による手動確認へ引き継ぐ。 GitHub の `origin/main` と検証用チェックアウトは `94fa8a01c49fe56dfc5dfe4bfc4891b60d1c7747` で一致。GitHub 上の同コミットの Vercel チェックは成功。本番は HTTP 200 で応答し、未認証の `/execution` はログイン画面へ遷移した。引き継ぎの検証アカウント用ファイルは今回の Cloud 環境に存在せず、本番の保存・読み戻しと Supabase の同期確認は手動確認に引き継ぐ。

| 残項目 | 確認結果と合格条件 |
|---|---|
| STAGE4 財務項目 | `Stage3ReadPanel` の「計画を保存」は、本文を `stage4_plan_documents`、期待する財務効果を `strategy_data.departments` 内の対象施策の `financeEffect`／`financeEffects` に保存する。財務効果の操作で `user_edits.finance:F1:amountYen` が変わらず戦略保存 RPC が発生したという引き継ぎの観測はこの設計に沿う。入力済みの草案を保存し、計算必須項目と確認条件がそろった場合は同じボタンで正式確認する。対象施策の保存後データ・再読込・復元は未確認。新画面は引き継ぎ時点で本番非公開。 |
| STAGE4 生成時の VALIDATION | 追加修正は不要と判断。コード上は検証を通過できなかった生成結果を `GENERATION_FAILED` とし、422 に `cause` と `messages` を含める。画面はメッセージ一覧と再試行操作を表示する。引き継ぎには同一施策の再実行が 201 となり、DRAFT が一件に維持された記録がある。今回このケースの本番再生成は行っていない。 |
| STAGE5 実績登録 | 施策の詳細で `summary` の「実績の登録（財務・KPI・KR）」を開き、対象年月と値を入力し、その枠内の「実績を保存」を押す。財務実績は `/api/stage5/finance-actuals`、KPI・KR は `save_strategy_departments_snapshot`。同名ボタンがあるため登録枠の内側を指定する。対象月の保存・再読込・復元は未確認。 |
| STAGE6 借入条件 | 「財務計画の詳細・設定」を開き、借入タブの `DebtPanel` で既存条件を編集。「財務計画を保存」で `strategy_data.csv_finance_data` の `financePlanAssumptions` を含むスナップショットを、会社・戦略・revision を照合して保存する。借入条件の保存・再読込・復元は未確認。一般の財務入力が合格済みという引き継ぎ結果は維持する。 |
| AI経営コンサルタントの承認 | STAGE2 の SWOT 変更案を対象とした場合、管理者が「承認して保存」を押すと `/api/ai-operations/stage2` が対象列を期待 revision で更新。クライアントは保存後の DB スナップショットを取り直して画面に反映する。既存の Jest テストにこの読戻しのモックと照合を追加。本番で承認前の不変、承認後の値、再読込、復元は未確認。 |
| 担当者 KPI 実績（OKR行あり・なし） | 既存 OKR 行がない施策も `okrsV2` があれば実行詳細を開く経路がある。どちらも担当ユーザー、実行開始済みの計画と既存の構造化 KPI/KR、有効な対象年月を要し、同じ部分保存 RPC を通る。既存 OKR 行ありの `pv-hub-2` と、行なしの条件に合う検証施策での実 Auth、DB 読戻し、画面再読込、復元は未確認。 |
| 最終判定と同期 | GitHub とローカルの基準コミット、Vercel のコミットチェック、本番 HTTP 応答まで確認。Supabase の対象行と公開中のデプロイのコミットは未照合。 |

既存の関連 Jest テストは 20 スイート・277 件成功、1 スイート・11 件スキップ。AI 承認の既存テストで保存後の読戻しが未設定だったため、現行の保存契約に合わせてテストのみ修正した。本番への書込み、機能フラグ変更、DB migration、PHASE2 worktree の操作は今回発生していない。

全体の `npm run type-check` は 59 件の型エラーで失敗。診断は今回の変更ファイル外にあり、組織アラインメント、STAGE2 の生成処理、Supabase クライアントなどに出ている。今回の検証範囲に対応する Jest の結果は上記のとおり。


### 手動確認の手順

本番の「PHASE52B2検証用」（`f8563201-a0e0-4579-9965-2fb55819cdf2`）だけを使用する。編集前に対象の値・履歴を控え、保存後は画面を再読込して同じ値を確認する。DB は Supabase の Table Editor または認証済みの読み取り REST で、`company_id` と対象の戦略・施策 ID で絞り、下表の項目を比較する。検証後は控えた値に戻し、DB を再確認する。実績の履歴も復元対象となるため、履歴を含めた復元手段が確認できるデータだけを使う。追加の本番 DB 変更が必要な場合は事前に別途判断を求める。

| 画面 | 操作・検証値 | 正常条件とDB確認箇所 |
|---|---|---|
| STAGE4「実行計画書」(`/okr`) | 文書画面を利用できる環境で `pv-route-1` の「期待する財務効果」を開く。既存の直接入力の売上額を現値＋10,000円にし、計算方式・期間などの既存条件を保って「計画を保存」。本番で画面が非公開なら未検証として記録する。 | 再読込で編集額が一致。正式確認条件がそろう場合は確認済みになる。`strategy_data.departments` の当該施策の `financeEffect`／`financeEffects` で金額と確認状態を照合する。 |
| STAGE5「実績の登録（財務・KPI・KR）」(`/execution`) | 管理職以上で実行中の施策を開く。該当する既存の財務実績の年月を選び、月額を現値＋1,000円にして、登録枠内の「実績を保存」を押す。 | 保存件数が表示され、同じ年月の再読込で変更額が一致。`strategy_data.departments` の当該施策の `financeActuals` を年月と項目キーで照合する。 |
| STAGE6「財務計画」 | 「財務計画の詳細・設定」の借入タブを開き、保存済みの借入の金利を現値＋0.1ポイント（例 2.0% → 2.1%）にする。返済試算を確認して「財務計画を保存」。 | 保存済み表示と再読込後の金利が一致。`strategy_data.csv_finance_data.financePlanAssumptions` 内の該当借入を照合する。 |
| AI経営コンサルタント | 管理者で「SWOTの強みに『PHASE1手動確認用』を追加して」と依頼。変更前後を読み、「承認して保存」を押す。 | 承認前は `strategy_data.strength` が元のまま。承認後は検証文言が一度だけ追加され、DB・画面再読込で一致。 |
| 担当者のKPI実績 (`/execution`)、OKR行あり・なし各1件 | 一般社員の担当者アカウントで、行ありは `pv-hub-2`、行なしは旧OKR行がなく `okrsV2` を持つ実行開始済みの担当施策を開く。登録枠で対象年月を選び、配送件数なら現値＋1件、別の指標なら単位に合う最小の入力刻み分だけ増やして「実績を保存」。 | 両施策で保存結果と再読込時の値が一致。`strategy_data.departments` の当該施策の `okrsV2` 内で対象KPIの `actual`／`actualHistory` を照合する。条件を満たす施策がない場合はそのケースを未検証と記録する。 |

生成時の単発の VALIDATION については、既存の再実行成功記録に基づき追加修正なし。別途 422 に遭遇したときは、表示された理由と再実行の結果を記録する。


### 経営者による本番手動確認の結果

**PHASE1作業は終了。** 経営者から、以下4項目の画面操作と保存が正常に完了したとの報告を受領した。

| 確認項目 | 本番手動結果 | DB照合の状態 |
|---|---|---|
| STAGE5 財務実績登録 | 操作・保存正常 | `strategy_data.departments[].projects[].financeActuals` の独立照合は未実施 |
| STAGE6 借入条件変更 | 「財務計画を保存」で操作・保存正常。この操作で財務条件を確定する | `strategy_data.csv_finance_data.financePlanAssumptions` の独立照合は未実施 |
| AI経営コンサルタントの承認付き保存 | 承認・保存正常 | 保存種別と対象列の独立照合は未実施 |
| 担当者のKPI実績登録 | 操作・保存正常 | `okrsV2` の実績・履歴の独立照合は未実施。OKR行あり／なし両ケースの内訳は報告に含まれていない |

本番 DB の認証情報と、対象を一意に特定できる手動確認の値・対象年月・時刻が今回の環境に提供されていないため、画面・保存の報告と DB 照合は区別した。値の復元と再読込の結果も個別には報告されていない。実施済みの操作は再試行していない。

STAGE4新画面の財務項目編集・保存は、本番未公開機能の公開時検証として別管理する。PHASE1の完了判定にその画面の合格は含めない。

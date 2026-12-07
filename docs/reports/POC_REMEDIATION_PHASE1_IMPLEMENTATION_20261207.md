# GROWTH SHIFT PHASE1 最終検証・本番移行準備

更新日: 2026-12-07
今回確認した作業開始HEAD: `753859f56bf3c5430ca246c21d0cdbefa0564770`
作業ブランチ: `codex/poc-phase1-bc-20261207`
本番DB接続・SQL実行・migration適用、main merge、production deploy: **未実施**

## 判定

**PHASE1は不合格、本番反映は保留。** 監査ID01・03の実装と隔離PostgreSQL/PostgRESTでの重要な権限・revision検証は確認した。今回、Supabase公式仕様に沿うData API停止を切替案として整理したが、実プロジェクトでの設定確認・実操作はしていない。Supabase Authを含む隔離環境、実画面、実企業answers2件数、本番相当Vercel制御と復旧経路は未検証である。

## 監査ID別の最終状況

| ID | 状況 | 確認済み | 未確認・残作業 |
|---|---|---|---|
| 01 保存基盤 | 実装済み、隔離PostgreSQL/PostgRESTで一部合格 | 全体保存・担当部門部分保存は期待revision必須のRPCを利用。authenticatedのstrategy_data直接UPDATEはテーブル権限・列権限とも拒否。旧形式相当PATCHはPostgRESTで403。古いrevisionはPT409。2つの同時RPCで1つが200、もう1つが409となりrevisionは1度だけ進んだ。 | 実ブラウザの旧tab、同一項目/異なる項目編集のUI状態保持、自動保存・手動保存・AI承認の実画面横断、実Supabase接続を含む試験は未実施。 |
| 03 業務別権限制御 | 実装済み、隔離DBで合成ロール試験済み | strategy_data、okrs、stage4_plan_documents、story_answers2、progress_logsにDB制御を追加。RPCは認証・所属・role・company/strategy・revisionを検証。service_roleの既存テーブル/列実効ACLはmigration内で前後比較。Storeは全体/部分保存RPCに接続。合成DBの2企業×admin/manager/member試験結果は前回実装報告の記録を維持。 | 実Supabase Auth/JWT、ブラウザ経由の2企業×3ロール、manager複数部門の実機、全service_role APIの本番相当統合は未実施。 |
| 04 失敗時復元 | 部分合格 | 保存競合・revision guard・局所データ保護のJestが成功。競合時のPT409と一方のみcommitされることをPostgRESTで確認。 | 実画面で保存失敗後に後続編集が保持されること、実APIの復旧導線は未確認。 |
| 08 answers2 | 保護実装済み、実企業互換性は未確認 | answers2集計SQLを追加。`[]`と旧副表データの曖昧さを意図的削除とみなさず、ガードtriggerが変更をPT409で拒否。副表の直接UPDATEはPostgRESTで403。migrationはanswers本文を読まず、answers12を変更しない。 | 実企業の件数・一致/不一致・旧データ状況は読み取っていない。曖昧件数は移行キューとして扱う。旧クライアントの実画面移行は未確認。 |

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

- **P0:** 実Supabase Auth/PostgREST構成と実ブラウザによる保存・権限・旧tab・二人二session・AI/通常操作の横断試験が未実施。
- **P0:** 本番相当gatewayで全write pathを一時停止し、migration後に解除する運用制御を検証できていない。
- **P1:** 実企業answers2件数・曖昧/不一致データは未確認。本番read-only precheckが必要。
- **P1:** manager複数部門、専用service_role finance API、Stage1〜6とすり合わせルームの実画面回帰は未確認。

実画面検証には、顧客・本番秘密情報から分離されたSupabase Auth環境、PostgreSQL schema/migrations、2企業×admin/manager/memberの合成ユーザー、2ユーザー×2 browser sessions、隔離AI接続先が必要。今回はSupabase CLI v3.5.0でFull Supabase local stack起動を試みたが、Docker overlayの空きが不足して大きなSupabase DB imageを取得できなかった。experimental native起動はCLI ownerが設定先に指定したSUPABASE_HOMEではなく、書込み不可の`/home/agent/.supabase`へ書き込もうとして失敗した。既存の隔離PostgreSQL/PostgRESTコンテナは維持し、顧客データ・本番変数は使用していない。従って今回もAuth/ブラウザ検証は未実施であり、環境確保が残る。

経営者/環境管理者による次の作業が必要: (1) 専用Supabase test projectを作成し、合成2社・admin/manager/memberのテストユーザーを登録する（本番backup/import禁止）、または空き容量に余裕があるローカルLinux/Docker環境を用意する。(2) Vercel project settingsでPause/Deployment Protection、Cron Jobsの有無と権限を確認する。(3) 必要ならこのスレッドにSupabase/Vercel接続を用意する。接続後も、本番変更は今回の禁止範囲に従って行わない。

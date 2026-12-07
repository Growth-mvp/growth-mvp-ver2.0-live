# GROWTH SHIFT PoC導入適格性改善 PHASE1 実装・検証報告

更新日: 2026-12-07
作業ブランチ: `codex/poc-phase1-bc-20261207`
監査基準: `a3847f80ba2d15a68690fbf3084e3bbf40acf1a3`
PR: Draft #39

## 最新追記：残存P0集中修正（2026-12-07）

以下は本追記を含む現時点の判定であり、その下にある「前回報告時点」の未実装記述を更新する。PR #39のhead commitは最終報告時点のGitHub PR情報を正とする。

### 実装状態

- **監査ID03のDB enforcementを実装:** `supabase/migrations/20261207000100_business_acl_snapshot_rpc.sql` を追加。strategy_data全体保存は `auth.uid()` から利用者を決めるmanager/admin専用RPCに限定し、期待revision必須、行ロック、company/strategy照合、システム管理列拒否を実施する。一般社員のdepartment部分保存は別RPCに限定し、既存snapshotとの差分を部門・施策・KRの安定IDで照合して、担当者本人・開始済み施策の実績履歴／進捗だけを許可する。目標値、担当者、採用状態、全社戦略・財務、部門構成、ID、revision等の差分は拒否する。
- `strategy_data`のauthenticated直接UPDATEと列単位UPDATEを剥奪。一般社員の直接INSERT/DELETEもrestrictive policyで拒否する。manager/adminの全体保存は新RPC、一般社員の担当実績は部分RPCに通す。
- `okrs`はrestrictive RLSで一般社員のINSERT/UPDATE/DELETEを拒否し、manager/adminの既存操作を維持する。`stage4_plan_documents`は正式計画の全書込みをmanager/adminに限定する。`progress_logs`は本人・所属企業を要求し、OKRに結び付くログは担当者本人だけを許可する（strategy snapshotのproject ownerを照合し、snapshotにprojectがない旧行だけDB OKR ownerをfallbackにする）。管理者フィードバック保護とID不変triggerを維持する。`story_answers2`はauthenticated読取互換を維持し、直接書込みは拒否する。
- `PUBLIC`/`anon`の対象データ権限と列権限を剥奪し、適用前後でservice_roleの対象5テーブルの実効テーブル・列権限が不変であることをmigration内で照合する。`okrs`緊急ACL runbookとは独立している。
- **旧ブラウザ対策:** 保存クライアントは必ず期待revision付きRPCを呼び、revision不明・古いrevision・権限外payloadを拒否する。古いbundleが直接UPDATEしてもPostgRESTのテーブルACLで拒否される。新しいrevisionだけを後付けして古いpayloadを直接送る経路もない。PGRST204時の危険な直接UPDATE fallbackを削除した。保存競合は409と再読込案内を返し、既存の画面状態は成功扱いにしない。
- `strategy_data`のrevision triggerが有効であることをmigration precheckで要求する。更新RPCがrevision triggerによってrevisionを1だけ進め、返却する全rowとrevisionが同じUPDATE結果になることを隔離DBで確認した。triggerがない状態ではmigrationを適用しない。
- 既存APIを棚卸しし、保存用browser経路はRPCへ変更した。Stage5 finance actuals APIはbearer認証・所属・manager以上・revision比較、Stage2 AI承認APIはbearer認証・admin・revision比較を既存実装で確認。progress logの通常画面はauthenticated RLS、AI log editは認証・所属・本人所有・strategy/OKR照合を行う既存経路を確認した。これら全APIのSupabase実接続試験はしていない。

### 隔離PostgreSQL 15で確認したこと

ネットワークなしの使い捨てPostgreSQL 15に合成データ2社を構築し、migration最新版を適用した。

| ケース | 結果 |
|---|---|
| Company A member: 担当KPI実績・作業進捗の保存 | 成功。revisionが1増加 |
| member: 全体strategy RPC、目標値変更、担当外・他社更新、strategy直接UPDATE/INSERT/DELETE | 拒否。保存済み目標・計画状態は不変 |
| member: OKR目標と正式計画書の直接変更 | 0 rows更新 |
| progress_logs: 担当者本人の登録／他社・担当外OKR | 本人の登録成功、他は拒否 |
| manager: 全体strategy保存、OKR目標変更、正式計画更新 | 成功 |
| Company B admin / manager / assigned member | 全体保存・担当実績保存が成功 |
| 旧クライアント相当のrevisionなし直接書込み／古いrevisionのRPC | ACL拒否／PT409拒否 |
| migration中のservice_role対象5テーブルACL | table/column実効権限の適用前後比較を通過 |

既存の財務実績ガード、実際のPT409 trigger、Supabase/PostgREST、二人二sessionの同時ブラウザ保存、AI実画面はこの合成fixtureで再現しておらず、合格扱いにしていない。

### テスト・適用手順・残存条件

- 保存関連Jest: **8 suites / 131 tests passed、exit code 0**。late timerによる終了後console出力をSSR snapshot保存とlocalStorageなしのテスト環境で抑止した。service_role経由の既存APIを含む追加Jestはfinance actuals 4件、AI log edit 4件、revision guard 12件が成功。Stage2 AI承認のPGlite試験は`DB_MIGRATION_TEST=1 NODE_OPTIONS=--experimental-vm-modules`で10件成功、モデル接続を要する1件は環境条件により未実施（既存skip）。
- 最終型チェック: **59 diagnostics**。基準mainと同数で、診断差分はunion型の表示順1件のみ。新規型エラーなし。
- `git diff --check`: 成功。
- 適用順: ① answers2 migration `20261207000000_story_answers2_legacy_read_only.sql` を先行適用済みであることを確認 ② `trg_strategy_data_bump_revision`の事前確認・追加・postcheckを完了 ③ `20261207000100_business_acl_snapshot_rpc.sql`を適用し全postcheck ④ migration後のアプリをdeploy。**本番では一切実行していない。**
- 切り戻し: 旧アプリへ戻すと直接UPDATEが失敗するため、migrationのACLを安易に復元してはならない。保存機能に障害が出た場合は書込みを止め、旧revisionless経路を再開せず、修正migrationまたは互換RPCを前進適用する。新migrationのSQL rollbackは用意・検証していない。現状、コードだけのrollbackは読み取り維持／保存停止になるので、DB rollback可能とは判定しない。
- **残存P0/P1:** Supabase/PostgRESTを含む本番相当環境での適用前後試験、実ブラウザの旧tab・AI・通常画面の統合試験、二人×二session同時保存、実財務guardの回帰は未確認。従ってP0のコード/隔離DB対策は実装済みだが、PHASE1合格・本番適用可とはしない。
- 実画面試験には、本番秘密情報を使わない隔離SupabaseまたはSupabase互換環境、認証可能な合成ユーザー2社×各admin/manager/member、revision triggerと同等のschema/migrations、2 browser sessions、AI操作を使う隔離API設定が必要。


## 前回報告時点の総合判定（上記の最新追記で更新）

**PHASE1は不合格（本番導入保留）。** 保存同期の一部、answers2旧データ保護、okrsの緊急ACL runbookを追加し、隔離PostgreSQLでACL変更と切り戻しを実行した。一方、監査ID03の業務別権限制御、旧ブラウザタブからのstrategy_data全体payload遮断、PHASE1-D横断検証は未完了であり、PoC導入の合格条件を満たさない。

本番DB接続・SQL実行・書込み、migration適用、mainへのマージ、本番デプロイは行っていない。隔離試験にはネットワークを無効にしたPostgreSQL 15と合成データだけを使用した。実Supabase/PostgREST、実画面、顧客データを使った検証ではない。

## 前回報告時点の合格条件ごとの結果（最新追記がID01/03を上書き）

| 監査ID | 結果 | 確認済み | 未完了・判定理由 |
|---|---|---|---|
| 01 保存基盤 | 部分合格 | 三者マージは安定ID基準を維持。重複部門名・legacy IDの混在、同名部門、名称変更と同時編集での衝突をテスト。STAGE4 lifecycleとAI承認保存は、保存後に同じrevisionのstrategy_data全snapshotを一度に読み、全snapshotを同期基準にする。 | 旧バンドルが直接送信する全体payloadをサーバー側で拒否できない。全経路共通のプロトコル障壁は未実装。PHASE1-D同時保存試験も未完了。 |
| 03 業務別権限制御 | 不合格 | `okrs`緊急ACLのprecheck/apply/postcheck/rollbackを隔離PostgreSQLで実行。answers2副表のACL制限案を隔離DBで実行。 | strategy_data、okrs、stage4_plan_documents、story_answers2、progress_logsを対象にした一般社員・担当外・管理職のAPI/RLS/UI/AI権限整合は未完了。manager複数部門管掌も実証していない。 |
| 04 失敗時復元 | 部分合格 | 既存のSTAGE4財務効果・進捗の局所rollback、保存競合テストを維持。対象保存関連テストを実行。 | 実画面・実DBで保存失敗と後続編集保持を横断検証していない。 |
| 08 answers2互換性 | 部分合格 | 本体空配列と副表に回答が残る曖昧ケースを移行確認対象として表示し、空配列だけで意図的削除と判定しない。隔離DBで変更をPT409拒否するtrigger、ACL、rollbackを試験。answers12を変更しないことを合成fixtureで確認。 | 実Supabaseの既存企業データ形状は未確認。旧クライアントの副表更新を実画面/APIで検証していない。 |

## 今回の変更

### 保存同期・legacy ID

- lifecycle保存後、departmentsとrevisionだけで古いbaselineを進めず、`strategy_data`のコミット済み全行snapshotを単一SELECTで取得する。返却revision・strategy・companyが保存応答と一致しない場合、同期基準を進めず再読込を案内する。
- AI承認のSTAGE2保存も同じ全snapshot同期に変更。AI routeの部分patchを全snapshotと誤認して基準にしない。
- answers2本体が空配列でlegacy副表に回答がある場合は、回答を表示できるようlegacy値を採用し、`answers2RequiresMigrationReview`を立てて通常保存を止める。
- 部門回答を名称でひも付ける旧形式では、重複名称を自動割当せず移行確認にする。canonical IDとID欠落行が同名の場合も衝突として扱う。名称変更時の旧名称参照を一意に解決する永続ID移行は未実施。
- `saveStoryAnswers2`の旧副表書込みhelperはread-onlyエラーを返すよう変更。answers12には手を加えていない。

### answers2副表のACL・互換性保護

- migration `supabase/migrations/20261207000000_story_answers2_legacy_read_only.sql` は副表のPUBLIC/anon/authenticated権限を制限し、authenticated SELECTとservice_roleの既存実効権限を維持するガードを含む。列ACLも調査・削除対象にする。
- main answers2が`[]`で、副表に非空回答がある会社の回答変更は、明示的な移行確認が済むまでDB triggerがPT409で拒否する。回答本文はtriggerのエラーに含めない。
- precheckはACLと業務データ本文を出さない集計のみを返す。rollbackはprecheckで保存したGRANTを照合・貼付けし、個別承認フラグを満たす場合のみ実行する。
- 推奨順序: ① `20261207_story_answers2_acl_precheck.sql` のACL確認と集計を保存 ② 曖昧件数・不一致件数を移行キューにする ③ migration適用を別途承認・実行 ④ postcheckでtable/columnの実効権限と集計を比較 ⑤ 問題時は保存済みACLを確認し、rollbackを別途承認して実行し、postcheckで復元を確認。今回、本番では一切実行していない。
- migrationの実DB適用はしていない。ローカルPostgreSQL合成fixtureでは副表のCRUD制限、列ACL、service_role権限、空+legacy回答のPT409、answers12保持、適用前ACLへの復元を確認。

### okrs緊急ACL runbook

以下の4ファイルを修正し、隔離PostgreSQLでprecheck→apply→postcheck→rollbackを実行した。

- `supabase/manual/20261207_okrs_acl_emergency_precheck.sql`
- `supabase/manual/20261207_okrs_acl_emergency_apply.sql`
- `supabase/manual/20261207_okrs_acl_emergency_postcheck.sql`
- `supabase/manual/20261207_okrs_acl_emergency_rollback.sql`

合成ACL条件ではauthenticatedのTRUNCATE/TRIGGER/REFERENCES、PUBLIC/anonの不要権限と列ACLを除去し、authenticated CRUDとservice_role権限を維持した。RLS policyと既存triggerの定義・状態が前後で不変であることを確認した。authenticated/service_roleの代表的な登録・更新も成功した。想定外のACL（service_roleがPUBLIC経由で得る権限等）ではapplyが例外停止し、状態を変更しないことを確認。rollbackは適用前の直接権限を復元し、applyが追加した直接GRANTを残さなかった。

**先行適用判断:** このrunbookは合成PostgreSQL上では検証済みだが、本番スキーマ・実ACLとの一致を確認していないため、本番への先行適用可とは判定しない。適用候補にはなったが、本番read-only precheckの結果照合・責任者承認が必要。okrs業務上の担当者制限を解決するものではない。

### 残る重要な権限・旧クライアント課題

- `strategy_data`の一般社員による全社戦略・財務条件変更、担当外施策更新、目標/担当者/採用状態/開始状態変更をDB/APIで統一して拒否する限定API/RPC移行は未完了。
- service_roleを使うAPIについて、全対象で認証・所属・業務認可の統一監査を完了していない。SECURITY DEFINER関数の内部認可・search_path・PUBLIC/anon EXECUTE・trigger-only helperの仕分け・`trg_propagate_company_change`波及範囲も全件確定していない。
- 旧タブのstrategy_data全体payloadをサーバー側で拒否するprotocol version gateは存在しない。revision CASを使わない旧コードの保存が残る限り旧ブラウザ対策は不合格である。UI再読込通知だけでは対策済みとしない。
- 既存managerの複数部門権限を単一department_id前提に変える変更はしていない。担当KPI/KR・実績登録の維持を含め、ロール別テストを実施できていない。

## PHASE1-D検証状況

| 検証項目 | 結果 |
|---|---|
| 2企業×3ロール、2ユーザー×2セッション | 未実施 |
| STAGE2+STAGE5同時保存、STAGE6+STAGE5同時保存 | 未実施 |
| STAGE4財務編集保存失敗、後続編集保持 | 単体テスト範囲のみ。実画面/実DB未実施 |
| 旧ブラウザタブ、AI経由と通常画面の認可一致 | 未実施。旧タブのserver-side gateも未実装 |
| DB直接更新拒否、担当実績の正常登録 | 未実施 |
| 既存企業データ維持、企業切替混入防止 | 合成/単体試験の既存範囲のみ。実環境横断未実施 |
| 既存保護guard | ACL合成試験ではRLS/trigger不変。財務/PT409/revision等の全実DB動作は未実施 |

テスト種別を区別する。Jestは単体/モック試験、PostgreSQLは合成fixtureの実SQL試験であり、Supabase実DBやブラウザ実画面試験の代替ではない。

## 検証結果

- 対象Jest: 4 suites / 45 tests passed（answers2 authority、department merge、lifecycle同期、answers2 migration static checks）。
- 保存関連Jestの前回実行では8 suites / 131 tests passedだったが終了後console出力でexit code 1だった。最新追記の修正後は同じ8 suites / 131 testsがexit code 0で完了。
- 未変更mainとブランチで、指定された3 suiteを同一node_modules・Node/npm・設定で比較。main/ブランチとも **21 failed, 12 passed**、失敗suiteと個々の失敗見出しは一致。内訳はCompanyAutofillPanel 13、payload-dryrun 7、agentPrompt 1。確認できた範囲では既存baseline失敗であり、今回の新規失敗は検出されなかった。
- 最終型チェックは基準main・変更branchとも **59 TypeScript errors**。診断のファイル・行・コードは全件一致し、今回の変更による追加診断なし。型unionの表示順が1件だけ異なる。
- `git diff --check`: 成功。
- 実行時に本番用環境変数は除外。利用環境にローカルSupabase/PostgRESTやブラウザ検証用の認証・専用検証企業がなく、実画面検証は成立しなかった。

## 適用順序・切り戻し

1. 未実施の業務別RBAC/旧client protocol gateを設計・実装し、同一隔離環境で保存経路を回帰検証する。
2. 本番には接続せず、適用担当者が別途承認した後に本番read-only SQLでスキーマ/ACLを照合する。回答件数SQLは集計だけを確認し、曖昧件数を移行キューとして扱う。
3. 本番変更を行う場合はanswers2 ACL migrationをレビュー済みmigrationとして、okrs ACL runbookは別の手動工程として適用し、各postcheckを実行する。今回の承認範囲では本番適用しない。
4. 切り戻しはanswers2用precheckで採取したACLを人が照合した後、`20261207_story_answers2_acl_rollback.sql`の承認ゲートを別途満たして適用し、ACL・trigger・集計を再確認する。okrsはprecheckが出した復元GRANTをrollback SQLに貼り、rollback後に実効権限・列権限・policy/triggerを照合する。

## 残存P0/P1と最終判断

- **P0:** 業務別RBACのDB/API enforcementが未完了。全社戦略/財務、担当外施策、目標/担当者等を一般社員から確実に保護できるとの実証なし。
- **P0:** 旧ブラウザbundleがrevision条件なしで古い全体payloadを保存できる経路をサーバーで閉じていない。
- **P1:** 実企業のanswers2 legacy状態、旧タブ副表更新、実Supabase ACL/RLS、実画面・AI・2企業/複数sessionの横断検証が未実施。
- **P1:** SECURITY DEFINER/RPC/triggerの認可と実効権限、manager複数部門、direct DB update制限を全対象で完了していない。

**PHASE1: 不合格（本番導入保留）。** 最新追記のID01/03コード対策は隔離PostgreSQLで確認したが、Supabase/PostgREST・実画面横断・本番ACL適合確認は未実施。Draft PR #39はレビュー可能だが、本番適用・main merge・本番deployの判断はできない。

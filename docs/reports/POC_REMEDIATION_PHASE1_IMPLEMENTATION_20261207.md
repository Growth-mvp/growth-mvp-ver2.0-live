# GROWTH SHIFT PoC導入適格性改善 PHASE1 実装報告

作成日: 2026-12-07  
作業ブランチ: `codex/poc-phase1-bc-20261207`  
監査基準: `a3847f80ba2d15a68690fbf3084e3bbf40acf1a3`

## 判定

**実装は部分完了。PoC本番導入の合格判定は保留。** 保存競合の一部とanswers2の新規保存経路、okrsのACL縮小用手動runbookを追加した。業務別RLS/API権限の全体整合、実DB試験、旧タブを含む隔離環境の横断検証は完了していない。したがって本報告をもって本番適用・導入可とは判定しない。

本番DBへの接続・SQL実行・書き込み、migration適用、mainへのマージ、デプロイは行っていない。今回のmigrationとmanual SQLはリポジトリ上の未適用ファイルである。

## PHASE別状況

### PHASE1-B-1 保存・競合制御

- `mergeStrategySnapshots`を追加し、Base/Local/ServerをID基準で三者マージする。部門・施策・ID付きKPI/KRの配列順序に依存せず、異なる項目の編集を併合し、同一項目の異なる編集、追加衝突、削除と編集、順序競合を保存停止として扱う。両側が同時変更したIDなし配列は位置で推測しない。
- 旧形式でdepartment IDがない場合、重複しない部門名から決定的な `legacy-dept:` IDを作り、マージ結果に保存する。部門名が欠落/重複する場合は停止する。旧データ用の移行キーであり、正式なID移行は別途検討が必要。
- 競合後の同期は全strategy snapshotに対して行う。通常の保存成功後は送信payloadでなく、revisionと全行を含む同一UPDATE応答を次回比較基準にする。応答からコミット済み全行を確認できない場合は保存基準を進めず、以後の保存を止める。
- STAGE5部分保存は更新後の同一行を取得して正規化済みsnapshotをStoreへ返す。finance-actuals APIはBearer本人・所属企業・manager以上を確認してから実行し、応答snapshotはDB内部管理列を除外した業務state mapperを通す。
- STAGE4 lifecycleは既存のexpected revision条件が成功した場合に限り、サーバーが返した保存済みdepartmentsと新revisionを基準に反映する。未保存ローカル編集はUI側に残し、基準には混ぜない。会社/戦略切替時の応答破棄を維持。
- **旧ブラウザタブの安全性は隔離環境で未検証。** revision条件付きの新コードは古いrevisionを拒否するが、旧バンドルが直接呼び出せる全保存経路・権限を閉じるAPI/RLS移行は完了していない。

### PHASE1-B-2 部分保存と失敗時復元

- STAGE4財務効果の失敗復元はdepartments全体の差し戻しを廃止し、同じ施策を安定IDで再特定して、保存操作が書いた項目が未変更の場合だけ戻す。後続の同一項目編集は残す。
- action progressも施策ID・actionKey単位で戻す。保存中に別施策/別項目へ加わった変更は全体rollbackで消さない。
- KPI/KR、財務実績、進捗、lifecycleの各経路は従来のrevision比較と業務検証を維持し、全snapshotを基準へ同期する。
- 通常画面とAI経路を含む隔離環境試験は未完了。保存中の衝突・会社切替・ネットワーク障害の実画面検証も未実施。

### PHASE1-B-3 answers2

- `strategy_data.answers2`を正本にし、配列が存在する場合は空配列も含めてその値を採用する。副表 `story_answers2` は本体列がNULL/欠落している旧行の読み取りfallbackに限定する。
- 本体revision確認前の副表先行upsertと、本体保存後の別要求upsertを通常保存から削除した。Storeのanswers2編集も本体のrevision付き自動保存へ寄せた。`answers12`は変更していない。
- 全snapshot readも本体を優先する。合成テストで本体のみ、旧副表のみ、両方一致、不一致、意図的な空、本体なしの6条件を確認。
- 旧コード/旧タブの副表直接書き込みを止める `20261207000000_story_answers2_legacy_read_only.sql` migrationを追加。これは未適用で、隔離DBでのGRANT/RLS検証も未実施。副表と本体の過去データの実値比較・旧企業のNULL/空配列区別の実DB検証が残る。

## PHASE1-C 権限管理

- `okrs`の過剰ACLに対し、適用前確認・適用・適用後確認・切り戻しの4つの手動runbookを作成した。authenticated CRUDを維持しつつTRUNCATE/TRIGGER/REFERENCESを除き、anon/PUBLIC権限を外す設計。適用前に実効権限、直接ACL、policy/triggerを記録し、service_role権限を保つ条件と、明示承認ゲートを含む。
- これは緊急ACL対策であり、okrsのmember向け業務範囲や担当者制限は解決しない。Supabaseの実行結果や通常業務への影響検証もまだない。
- strategy_data、story_answers2、stage4_plan_documents、progress_logsの役割・部門別権限をAPI/RLS/列権限まで揃える作業は未完了。strategy_data.departmentsは戦略と社員の実績が混在するため、一律拒否を避けるための代替経路が必要。
- trigger-only SECURITY DEFINER関数と通常RPCのEXECUTE権限・search_path・呼出元監査、trg_propagate_company_changeの用途、関連rls_private関数の網羅確認は未完了。

## 監査IDと追加DB所見

| 対象 | 状況 |
|---|---|
| 01 保存競合/部分同期 | 共通snapshot mergeと主要部分保存の同期・rollbackを実装。旧クライアント・全画面の横断実証は未完了。 |
| 03 権限管理 | okrs ACL runbookとanswers2 legacy ACL migrationを追加。業務別RLS/API権限全体は未完了。 |
| 04 失敗時復元 | STAGE4財務効果とaction progressを対象項目に限定。全保存経路の実画面試験は未完了。 |
| 08 answers2 | 本体正本化と旧データfallback条件を実装。migration適用前の互換・副表物理整合確認が残る。 |

2026-12-07読み取り調査で確認されたRLS有効/ FORCE RLS無効、各テーブルの既存15トリガー、company_membersの保護、progress_logsの本人/企業条件、stage4_plan_documentsのmember書込、strategy_dataの全列更新、okrsの高権限、SECURITY DEFINER関数のEXECUTE権限所見について、本番DB状態は変更していない。okrs以外の実効ACL調整とrole制限は完了していない。既存トリガーはコードからもDBからも変更していない。

## 変更ファイル

- `lib/strategy/departmentsMerge.ts` / `.test.ts`
- `store/strategyStore.ts`
- `lib/stage4/planView/financeBridgeStore.ts` / `.test.ts`
- `lib/stage4/planView/lifecycleBridgeStore.ts` / `.test.ts`
- `lib/stage5/partialStrategyWrite.ts`
- `lib/stage5/actionProgressStore.ts`
- `lib/stage5/financeActualStore.ts`
- `lib/stage5/krActualSave.ts`
- `app/api/stage5/finance-actuals/route.ts`
- `utils/supabase/strategy.ts` / `utils/supabase/strategyPartial.ts`
- `lib/strategy/answers2Authority.ts` / `.test.ts`
- `supabase/migrations/20261207000000_story_answers2_legacy_read_only.sql` / static test
- `supabase/manual/20261207_okrs_acl_emergency_{precheck,apply,postcheck,rollback}.sql`
- 本報告

## 検証

- 対象テスト: **6 suites / 63 tests passed**。merge、answers2選択、partial revision write/retry、財務効果の失敗復元（保存中の別施策編集を含む）、lifecycle同期。
- 全テスト（最終コード）: **644 passed / 21 failed / 81 skipped / 2 todo (669 suites; 22 suites skipped)**。失敗は `eval/quality/payload-dryrun.test.ts` (7)、`components/stage1/CompanyAutofillPanel.test.tsx` (13)、`lib/agentPrompt.stage1.test.ts` (1)。いずれも今回の変更ファイル外だが、未変更mainとの比較実行はしていないため「既存失敗」とは断定しない。
- 保存/権限関連の重点テストは最終段階で個別に64件、73件、10件が通過（spec重複を含むため単純合算しない）。
- `git diff --check`: 成功。
- `tsc -p tsconfig.json --noEmit`: **59件の既知エラー**。変更対象ファイルに新規エラーは出ていない。エラーは他ファイルにある既存型不整合を含む。
- DB migration/SQL: 構文確認と静的条件確認のみ。DBへ接続・実行していない。
- 実画面/実DB: 未実施。モック/単体検証と実DB検証を区別し、合格扱いにしていない。

## migrationと適用順序

このブランチに新しい `story_answers2` ACL migrationがある。適用前に隔離DBで旧クライアント保存拒否、本体answers2保存、NULL/空/副表のみの復元、AI参照、answers12、service_role権限を検証する必要がある。okrs manual SQLはmigration runnerに含めず、precheck結果保全後に別途承認を得て手動実行し、postcheckを行う。今回どちらも未適用。

切り戻しは、answers2 migrationなら手動のprecheckで保存したACLを元にGRANTを復元するmigrationを別途作成してレビューする。現時点で自動rollback migrationはない。okrsはprecheckが出力したGRANT文のみをrollback runbookへ貼り、別途承認後に戻す。

## PR・リスク・判断事項

- ブランチ: `codex/poc-phase1-bc-20261207`。コミット: `8a7c4551c940ee8d191dd4bde90274c9619f66d7`。Draft PR: #39 (`https://github.com/Growth-mvp/growth-mvp-ver2.0-live/pull/39`)。
- PR作成時点でmainは監査基準SHAのまま。マージ・デプロイしていない。
- 本番適用順は、隔離環境での保存・権限検証と旧バンドル拒否設計を完了し、経営者/責任者がanswers2 legacy fallbackとrole別直接更新制限を承認した後に決定する。未完了検証のまま本番へ進めない。
- 主な残存リスク: 全保存経路の三者マージへの統一不足、部署IDの決定的legacy代替、旧タブのstrategy_data直接更新、業務別RLS/APIの未完了、answers2の実DB legacy形状未確認、okrs member CRUD継続。
- 経営者が判断すべき事項: 旧企業のmain answers2が空配列で副表だけに値がある場合の正本選択、managerが複数部門を管掌する既存モデルとの整合、okrs member直接CRUDの代替保存経路・適用時期。

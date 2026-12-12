# DB権限整理・招待経路の情報露出対策

## 状態

- 開発ブランチ: `codex/db-permission-hardening-20261212`
- 基準: `59868bd7`（PR #79・#80を含むとユーザー提供）
- 本番DB、growth-staging、main、Vercel本番には接続・変更していない。
- migrationは作成済みだが未適用。実DBの事後確認は未実施。
- 以前共有されたgrowth-stagingの棚卸しでは、基礎publicテーブルはcompanies、company_members、strategy_data、company_invites、audit_logsの5件で、その後STAGE4専用オブジェクトが追加された。org_alignment_%はその棚卸しに含まれていない。ただし、このターンでは現行stagingを再照会していないため、現在の実在状態とは区別する。実DBアクセス制御の最小隔離検証としてPGlite合成スキーマを用いた。migrationは対象オブジェクトが見つからない場合に停止する。

## 根拠となる本番実測

2026-12-12にユーザーから共有された読み取り専用結果を使用した。publicの表・ビューは合計40件で、anonに何らかの実効権限があったのは次の6件。したがって、anon権限のない残りは34件（以前の「38件」は誤記）。

| オブジェクト | anonにあった権限 |
| --- | --- |
| `org_alignment_cases` | SELECT, INSERT, UPDATE, MAINTAIN |
| `org_alignment_insight_sources` | SELECT, INSERT, UPDATE, DELETE, MAINTAIN |
| `org_alignment_insights` | SELECT, INSERT, UPDATE, DELETE, MAINTAIN |
| `org_alignment_requests` | INSERT, UPDATE, DELETE, MAINTAIN |
| `org_alignment_shared_topics` | SELECT, INSERT, UPDATE, DELETE, MAINTAIN |
| `org_alignment_stage_reflection_candidates` | SELECT, INSERT, UPDATE, DELETE, MAINTAIN |

anonのTRUNCATE、REFERENCES、TRIGGERはなかった。RLSは行アクセスの防御層として残るが、不要なSQL権限を剥奪する。

publicの既定ACLは作成者`postgres`と`supabase_admin`に、anon・authenticated・service_role等への明示的な権限付与を含む。トリガー関数20件中15件にanon EXECUTEがあり、複数にPUBLIC経由の実効EXECUTEもあった。トリガー関数はトリガー発火にEXECUTE ACLを必要としない。

`rls_private`はPostgREST公開スキーマ（`public`, `graphql_public`）に含まれないことをPGRST106で確認済み。anonにUSAGE/EXECUTEはなく、authenticated用RLSヘルパーは維持する。具体的な問題は確認されていないため変更しない。

招待経路では、招待先メール等のサーバーログ出力、内部例外文の応答・ログ出力、トークンをURLクエリに含める新規リンクが確認された。Vercelログ保持・クエリ記録の実測は未確認。

## PR #81 最終整理

2026-12-12の本番実測とこのPRの変更を突合し、migrationの対象を次のallowlistに固定した。

- 表・ビュー等: 本番で実効anon権限が確認された6件のみ（上表）。同じ名前のpublicオブジェクトが6件そろわない場合は停止する。
- シーケンス: 上記6 relationの列に所有関係（`serial`/identity dependency）があるpublicシーケンスのみ。名前の接頭辞による対象拡張はしない。
- trigger function: 本番実測20件のpublic-schema routine全て。`pg_proc`から関数名・引数なし・schema・戻り値`trigger`・owner postgresを確認し、対象集合が異なる場合は停止する。19件の接続状態と未接続の`touch_updated_at()`は別に確認する。6 relationも本番で確認された通常テーブルであることを要求する。
- default ACL: public内のanon向け直接default grantは`postgres`所有分だけを変更する。事前実測ではpostgresがsupabase_adminのメンバーではなく、publicにsupabase_admin所有オブジェクトも0件だったため、supabase_adminのdefault ACLは変更しない。
- `rls_private`関数・権限・ポリシーは変更しない。既存のauthenticated向けRLS補助権限を維持する。

supabase_adminのpublic既定ACLと、postgres / supabase_adminの全スキーマにまたがるPUBLIC関数既定EXECUTEは今回変更しない。前者はpostgresがそのロールのメンバーではなく、publicに同ロール所有オブジェクトもないため対象外とする。後者は影響範囲が広く、作成される関数のRPC公開性や将来のmigration運用を変えるため、別途設計・承認する将来課題とする。いずれも残存課題として記録する。PUBLIC既定EXECUTE由来の将来関数の実効権限が自動で消えるわけではない。今回のmigrationが保証するのは実測対象とpostgres所有分のpublic anon向け直接default grantであり、すべての将来RPCではない。

トリガー関数の追加確認: 20件は`pg_proc`から検証し、接続状態とは独立して権限を整理する。接続実測はpublic関数19件、`touch_updated_at()`未接続、`rls_private.progress_logs_guard_identity()`がpublicテーブルへ1件接続。migrationは後者を変更せず、publicテーブル上のトリガー定義・関数接続先・有効状態を適用前後で比較する。PGliteでこの構成のmigration/Postcheckとトリガー発火を検証した。PGliteのbootstrap `postgres`はSUPERUSER属性を外せないため、非superuser状態そのものは再現不可だった。PostgreSQL固有の実行可否はClaude Codeの隔離PostgreSQL 17検証で補完する。

他の停止条件との照合: 実測で確認済みなのは6テーブルと20関数の存在、所有者postgres、対象関数接続19件、touch未接続、rls_private guard接続1件、postgresが非superuserかつsupabase_adminの非メンバーであること。migrationはpostgres自身が所有するテーブル・関数・default ACLだけを変えるため、superuser権限やsupabase_admin membershipを要求しない。global anon default ACLの有無は共有された実測表では独立に判定できないため、migrationのfail-closed条件として維持し、実行前SQLで確認する。

## 実装

### DB migration

`supabase/migrations/20261212000100_api_role_privilege_hardening.sql`

- 対象は上記の実測allowlistのみ。別のorg_alignment名、未計測シーケンス、rls_private関数は変更しない。
- 対象オブジェクトからanonの表・列・シーケンス権限を剥奪。
- APIロール（anon/authenticated/service_role）およびPUBLICから、対象trigger functionの直接EXECUTEを剥奪。トリガー自体は変更・無効化しない。
- `postgres`がpublic内に作る表・シーケンス・関数に対するanon向け直接既定ACLを剥奪する。supabase_admin分は権限昇格なしには変更できないため、そのまま残す。
- PUBLIC関数既定EXECUTEは全スキーマで維持し、今回のmigrationでは変更しない（将来課題）。
- authenticated/service_roleのorg_alignment実効権限を適用前後で比較し、減少があればtransactionを失敗させる。
- グローバルanon default ACL、継承PUBLIC等により対象権限を確実に除去できない場合は、transaction内で停止する。権限を広げたり推測で別オブジェクトを変更しない。

合成DBによるPGlite試験では、anon拒否、authenticated/service_roleの権限維持、2社のRLS分離、列・シーケンス権限、postgres/supabase_adminそれぞれの将来オブジェクトACL（postgresのanon直接grantは除去、supabase_adminのACLは維持）、トリガー発火、service_role RPC、rls_privateヘルパー維持を検証した。これは本番スキーマ全量の証明ではない。

### 招待処理

- 新規招待URLはトークンをfragment（`#token=`）に置く。ブラウザfragmentはHTTPリクエストURLに含まれない。
- クライアントはfragmentを履歴から直ちに消し、同一オリジンJSON POSTでHttpOnly cookieへ交換する。交換APIはOriginとJSON Content-Typeを検証し、応答はno-store/no-referrer。
- 既発行の`?token=`リンクは期限内に限り従来handoffで受け付ける。これらは旧形式のためURLアクセスログに残る可能性があり、既存リンクの期限・ログ保持は今回未検証。
- infoエンドポイントはすべての結果にprivate no-storeとno-referrerを設定。
- `/api/invites/create`と`/api/admin/members/invite`の新規リンクをfragment形式にする。招待先メール・会社ID・リンクトークン等をconsoleへ出さず、内部例外message/stackをクライアントへ返さない。ログにはエラー名またはDBエラーコードのみ残す。
- 業務上必要な招待メール送信、受諾時の本人・メール一致確認、DB監査イベントは維持する。

## 検証

実行したローカル確認:

- PGlite migrationテスト: 4 tests PASS。
- 招待API / クライアント / migration / 操作レジストリ関連9 suites: 531 tests PASS。
- 操作レジストリの参照行テストも全体JestでPASS。
- precheck/postcheck SQLをPGliteで構文実行: 両方1結果セットで成功。
- PGliteでmigration適用後にpostcheckを実行: 6項目PASS、rls_privateはINFO（公開schema設定は別途確認）。
- 全体Jest: 最終コードの招待エラー詳細を固定化する2行修正前に704 suitesを実行し、22 skipped、665 passed、17 failed。8399 passed / 62 skipped / 2 todo。失敗17 suiteはいずれも、この実行環境のJestがsymlink先`node_modules`のESMパッケージ`unified`または`react-markdown`をCommonJSとして扱い、`ReferenceError: exports is not defined`になった。最後の2行修正後に招待・migration等9 suites（531 tests）と型チェック・buildを再実行してPASS。全体Jestは合格扱いしない。
- `npm run type-check`: PASS。
- `npm run build`: PASS（Next.js build compile・静的ページ生成完了）。既存の`@upstash/redis/nodejs.mjs` Edge Runtime warningあり。
- PR #81最終整理後の関連テスト: migration PGliteと招待リンク/APIの11 suites、84 tests PASS。招待テストには新fragmentリンクの作成、fragment→cookie handoff、info/accept/complete、旧query形式handoff、失敗系を含む。
- PR #81のトリガー事前チェック修正後（Codexで今回実施）: migration/PGliteの6 tests PASS、型チェックPASS。事前・事後SQLで20関数の一覧と接続状態を分離して検証し、未接続のtouch関数もEXECUTE剥奪、既存トリガーの状態・接続先不変、private guard ACL不変を確認。事前・事後SQLはテスト内で実行済み。
- 今回ユーザーから共有されたClaude Code結果（Windows環境、Codexでは再実行せず）: ESM関連17 suites / 288 tests PASS、招待・migration関連18 suites / 713 tests PASS、型チェックPASS。本番DB事前確認では、postgres非superuser・supabase_admin非member・public内supabase_admin所有オブジェクト0件・6対象テーブルと20トリガー関数の一致を確認済みとの報告。
- 以前の全体JestではCodex実行環境のsymlink先`/workspace/growth-shift-audit/node_modules`にあるESM依存をCommonJSとして読み込んだ`ReferenceError: exports is not defined`により、次の17 suiteが失敗した履歴がある。今回Claude Codeから、この17 suiteを含むESM対象17 suites / 288 tests PASSとの後続結果が共有されたため、これらを現在の未解決失敗とは扱わない。
  1. `lib/plans/bankFinancialText.test.ts`
  2. `components/CEOChatPanel.companion.test.tsx`
  3. `app/api/plans/[audience]/generate/route.bankFinancial.test.ts`
  4. `components/CEOChatPanel.test.tsx`
  5. `lib/stage4/plan/projectPlanPdf.test.ts`
  6. `lib/plans/bankFinancialUnitWarning.test.ts`
  7. `lib/plans/export/consistency.test.ts`
  8. `lib/plans/export/bankPdfTableLayout.test.ts`
  9. `lib/plans/numericNotation.test.ts`
  10. `lib/plans/export/planExportDocument.test.ts`
  11. `lib/plans/export/toPdf.test.ts`
  12. `lib/plans/export/stage4Look.test.ts`
  13. `lib/plans/export/toWord.test.ts`
  14. `components/export/PlanPreview.financeEffect.test.tsx`
  15. `lib/plans/export/companyName.test.ts`
  16. `lib/plans/export/pdfAmountCells.test.ts`
  17. `components/CEOChatMarkdown.test.tsx`
- 実Supabase Auth/Data API試験、組織変革ルーム実DB試験、実トリガー実行、本番/stagingのSQL実測は未実施。
- 本番適用の結果を合格扱いしない。

## 適用前後の手順

1. 対象DB名・Project refを人手で確認し、本番GROWTHとgrowth-stagingを取り違えていないことを確認する。
2. `supabase/manual/20261212_api_role_acl_precheck.sql`を対象DBのSQL Editorで読み取り専用実行する。publicのorg_alignment接頭辞とtrigger inventoryは棚卸し用途で表示されるが、変更対象はこの報告書の明示allowlistのみ。
3. 共有された本番実測と差分があれば停止する。migrationは6 relationと20 public trigger functionの一致を要求する。対象外のtrigger functionが増減した場合も停止する。global anon default ACLが検出された場合も停止する。既定ACLはpostgres所有分のみを変更し、supabase_admin分は事後確認でINFOとして記録する。
4. 承認された環境でmigrationを単一transactionとして適用する。失敗・postcheck例外時はtransaction全体がrollbackされる。
5. `supabase/manual/20261212_api_role_acl_postcheck.sql`を実行する。6 relation/所有シーケンスのanon実効権限なし、20 trigger functionのAPI/PUBLIC EXECUTEなし、postgres所有のpublic anon直接default grantなしを確認する。supabase_adminのpublic anon default ACLとPUBLIC関数既定EXECUTEはINFOとして表示し、このmigrationのPASS条件に含めない。rls_privateは情報表示だけで、既存のPGRST106公開スキーマ確認を別途維持する。
6. authenticatedとservice_roleの組織変革ルーム正常系、企業A/B拒否、trigger発火、対象API経路を環境固有JWTで確認する。機密データを使わず、既存データを変更しない試験データを用いる。
7. 招待はテスト招待でfragmentリンク→cookie交換→情報表示→受諾の正常系、期限切れ/改ざん/別Originの拒否、ログにPII/トークン/内部詳細がないことを確認する。

## 停止条件・切り戻し

- owner/role/対象relation/trigger functionが想定と異なる、global anon default ACLがある、権限スナップショットが保てない、migration/Postcheckが失敗する場合は停止し、広いGRANTやポリシー変更を行わない。
- transaction内失敗は自動rollback。適用後の権限を戻すためにanon全権限やtrigger EXECUTEを一括復元しない。既存機能への影響が見つかった場合、対象関数・呼び出し元を特定し、必要最小限の明示GRANTを別途レビューする。
- 新しい招待fragment形式のアプリをrollbackする場合、旧アプリはfragmentを処理できない可能性がある。期限内の新規fragmentリンクを旧query形式へ再発行するか、fragment対応版を維持する。旧query形式の既発行リンクは互換性のためhand-off経由で期限まで受け入れる。

## ファイル

- `supabase/migrations/20261212000100_api_role_privilege_hardening.sql`
- `supabase/migrations/20261212000100_api_role_privilege_hardening.test.ts`
- `supabase/manual/20261212_api_role_acl_precheck.sql`
- `supabase/manual/20261212_api_role_acl_postcheck.sql`
- 招待API/clientの各route・関連テスト（git diff参照）

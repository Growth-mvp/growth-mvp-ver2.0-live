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

## 実装

### DB migration

`supabase/migrations/20261212000100_api_role_privilege_hardening.sql`

- 対象: `public.org_alignment_%`の表・ビュー等、関連シーケンス、publicテーブルのtrigger function（関数スキーマpublic/rls_private）。
- 対象オブジェクトからanonの表・列・シーケンス権限を剥奪。
- APIロール（anon/authenticated/service_role）およびPUBLICから、対象trigger functionの直接EXECUTEを剥奪。トリガー自体は変更・無効化しない。
- `postgres`と`supabase_admin`がpublic内に作る表・シーケンス・関数に対するanon既定ACLを剥奪。
- public関数の新規作成時にPUBLIC経由でanonへEXECUTEが付く問題を防ぐため、両作成者の関数既定ACLからPUBLIC EXECUTEも剥奪する。PostgreSQLではスキーマ単位のREVOKEでグローバルPUBLIC既定権限を打ち消せないため、この設定は**両ロールが将来作成する関数の全スキーマ**に影響する。既存関数・既存ACL・他スキーマのACLは変更しない。今後の関数は必要なAPIロールへ個別GRANTが必要。適用前にこの運用影響をDB担当者が確認すること。
- authenticated/service_roleのorg_alignment実効権限を適用前後で比較し、減少があればtransactionを失敗させる。
- グローバルanon default ACL、継承PUBLIC等により対象権限を確実に除去できない場合は、transaction内で停止する。権限を広げたり推測で別オブジェクトを変更しない。

合成DBによるPGlite試験では、anon拒否、authenticated/service_roleの権限維持、2社のRLS分離、列・シーケンス権限、将来作成オブジェクトの既定ACL、トリガー発火、service_role RPC、rls_privateヘルパー維持を検証した。これは本番スキーマ全量の証明ではない。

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
- 実Supabase Auth/Data API試験、組織変革ルーム実DB試験、実トリガー実行、本番/stagingのSQL実測は未実施。
- 本番適用の結果を合格扱いしない。

## 適用前後の手順

1. 対象DB名・Project refを人手で確認し、本番GROWTHとgrowth-stagingを取り違えていないことを確認する。
2. `supabase/manual/20261212_api_role_acl_precheck.sql`を対象DBのSQL Editorで読み取り専用実行する。
3. 共有された本番実測と差分があれば停止する。migrationはpublicの対象接頭辞、owner、role構成を前提にしており、global anon default ACLを検出した場合も停止する。
4. 承認された環境でmigrationを単一transactionとして適用する。失敗・postcheck例外時はtransaction全体がrollbackされる。
5. `supabase/manual/20261212_api_role_acl_postcheck.sql`を実行する。org_alignment relation/column/sequenceのanon実効権限なし、trigger functionのAPI/PUBLIC EXECUTEなし、public anon defaultsなしを確認する。rls_privateは情報表示だけで、PGRST106の公開スキーマ確認を別途維持する。
6. authenticatedとservice_roleの組織変革ルーム正常系、企業A/B拒否、trigger発火、対象API経路を環境固有JWTで確認する。機密データを使わず、既存データを変更しない試験データを用いる。
7. 招待はテスト招待でfragmentリンク→cookie交換→情報表示→受諾の正常系、期限切れ/改ざん/別Originの拒否、ログにPII/トークン/内部詳細がないことを確認する。

## 停止条件・切り戻し

- owner/role/対象テーブルが想定と異なる、global anon default ACLがある、権限スナップショットが保てない、migration/Postcheckが失敗する場合は停止し、広いGRANTやポリシー変更を行わない。
- transaction内失敗は自動rollback。適用後の権限を戻すためにanon全権限やtrigger EXECUTEを一括復元しない。既存機能への影響が見つかった場合、対象関数・呼び出し元を特定し、必要最小限の明示GRANTを別途レビューする。
- 新しい招待fragment形式のアプリをrollbackする場合、旧アプリはfragmentを処理できない可能性がある。期限内の新規fragmentリンクを旧query形式へ再発行するか、fragment対応版を維持する。旧query形式の既発行リンクは互換性のためhand-off経由で期限まで受け入れる。

## ファイル

- `supabase/migrations/20261212000100_api_role_privilege_hardening.sql`
- `supabase/migrations/20261212000100_api_role_privilege_hardening.test.ts`
- `supabase/manual/20261212_api_role_acl_precheck.sql`
- `supabase/manual/20261212_api_role_acl_postcheck.sql`
- 招待API/clientの各route・関連テスト（git diff参照）

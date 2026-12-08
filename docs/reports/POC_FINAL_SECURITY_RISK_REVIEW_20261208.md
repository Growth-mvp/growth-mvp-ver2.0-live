# PoC 開始前の最終セキュリティリスク確認（2026-12-08）

調査のみ。コード変更、本番 DB 変更、本番設定変更、負荷試験は行っていない。本番 DB は読み取り専用のカタログ照会と、公開の anon キーによる件数の確認（行の中身は取得しない）に限った。
既存の監査（`docs/audit/GROWTHSHIFT_SECURITY_REVALIDATION_20260831.md`、`docs/security-log/audits/…`、`docs/reports/RBAC_*`）と、PHASE1〜5 の検証証跡を前提とし、合格済みの項目は再調査していない。
既知の残タスク 8 件（`SECURITY_AUDIT_A1_A4_20261208.md` 第 9 章）は、新たな重大リスクがないため再調査していない。

## 1. 判定の方法

- **確認済み**：本番の読み取り（カタログ・件数）またはコードの直接確認で、根拠を示せたもの。
- **一部確認**：一部のルートや関数だけを確認し、残りは未確認のもの。
- **未確認**：証跡がなく、確認していないもの。合格とはしない。

## 2. 重点 5 項目の結果

### (1) 企業間のデータ分離 — 概ね確認済み。一部は未確認

確認済み：
- 公開表（public）の全表で RLS が有効（本番のカタログで確認。RLS が無効な表はなし）。
- `strategy_data`、`audit_logs`、`company_members`、`okrs`、`stage4_plan_documents`、`org_alignment_cases` などのポリシーは、会社（`company_id`）と利用者（`auth.uid()`）で範囲を限っている。
- `org_alignment_shared_topics` の `TO public` のポリシー（`publication_state IS NULL`）は、いずれも **RESTRICTIVE**（条件の追加）で、単独では権限を与えない。権限を与える PERMISSIVE のポリシーは、会社の admin と「公開済みで会員」に限定されている。
- anon キーで `org_alignment_shared_topics` に問い合わせると 401（`company_members` への権限がないため）。このため現状は拒否されている。ただし、これは偶然の防御であり、堅牢な防御ではない（第 3 章の R5）。
- ask-ceo-agent：会社 ID は、戦略から解決した会社と一致することを確認し、所属を検査している。個人コンテキストは本人（`authUserId`）のものだけを読む。
- 一般社員の戦略データへのアクセスは、所属による制限と、サービスロールを使う API の会社範囲の検査で制限されている（`loadStrategyAccess` で確認）。

未確認・注意：
- `strategy_data` の UPDATE ポリシー（PERMISSIVE、役割の条件なし）は、会社の所属だけで通る。現在は `authenticated` に UPDATE 権限がないため REST からは実行できない。権限が付与されると、一般社員が戦略を更新できる（第 3 章の R4）。
- `story_versions`（297 行）は、会社が存在しない行を含む（データ整合の問題。第 3 章）。
- 全 API の会社範囲を、個別に再検証はしていない（既存の RBAC 監査と本調査のサンプル）。

### (2) 管理者・管理職・一般社員の権限制御 — 一部確認済み

確認済み：
- `strategy_data` の INSERT は、RESTRICTIVE ポリシー（admin と manager）で制限されている。DELETE は admin のみ。
- `save_strategy_data_snapshot`（戦略の保存 RPC）は、認証、会社の所属、役割（admin・manager）、戦略と会社の一致、revision の一致を確認している。
- `stage4_use_draft` は、役割（admin・manager）を確認している。
- `audit_logs` の SELECT は、会社の admin のみ。UPDATE・DELETE は拒否。
- `company_members` の SELECT は本人の行だけ。
- ask-ceo-agent の出し分け：admin 限定の入力、admin・manager 限定の会社コンテキスト、利用者の役割に応じた操作候補の制限を確認。
- 管理者 API（メンバー削除など）は、admin の確認、最後の管理者の保護を確認（既存の監査結果と一致）。

未確認・注意：
- 第 3 章の R4（strategy_data の UPDATE）。
- 管理職（manager）の権限範囲は、APIごとに個別には再確認していない。

### (3) AI 経営コンサルタント経由の権限逸脱・情報漏えい — 確認済み（設計レベル）。注意点あり

確認済み：
- 会社、所属、役割による制限（上記）。
- 個人プロフィールは本人のものだけ。組織変革の告知は、公開済みで会社の一致するものだけ。
- 組織変革の匿名依頼の依頼者は、AI の入力に含まれない（依頼者の識別子を読み込んでいない）。

注意：
- プロンプトインジェクションへの対策は、キーワード検出などの**ヒューリスティック**のみ（`checkSuspiciousKeywords`）。AI の出力が、利用者の役割を超える情報を含む可能性は、完全には排除できない（推定）。役割による入力の制限（admin 限定の情報を manager・member に渡さない）が、主な防御。
- AI 系の出力と監査（`agent_logs` の管理者による閲覧）は、既存の設計どおり。

### (4) API・RPC・PDF 出力等を経由した不正アクセス — 一部確認済み

確認済み：
- 廃止された API（`generate-department-summary`、`knowledge`）は 410 を返す。
- `market/pbr` はダミーデータのみ（外部 API を呼ばない）。
- `search/operations` は静的な操作一覧のみ（DB を参照しない）。
- `invites/info`・`invites/handoff` は、招待トークン（HttpOnly Cookie）で保護。
- SECURITY DEFINER の RPC のうち、`authenticated` が実行できる 16 件を本番から確認。`delete_org_alignment_case`、`save_strategy_data_snapshot`、`stage4_use_draft` は、認証と会社・役割の検査を確認。
- PDF 出力：サーバー側の PDF 生成の経路はない（ブラウザ側で生成）。サーバーの出力経路が増えていないことを確認。
- 認証の呼び出しを、ルートのファイルと直接の import から探索した。候補 7 件の内訳：廃止（410）2 件（`generate-department-summary`、`knowledge`）、ダミーデータ 1 件（`market/pbr`）、静的データ 2 件（`search/operations` と `details`）、招待トークン保護 2 件（`invites/info`、`invites/handoff`）。いずれも顧客データへの直接のアクセスはない。

未確認・注意：
- SECURITY DEFINER 関数の残り（`stage4_assign_project_identity`、`stage4_plan_documents_owner`、`is_company_member` など）は、定義を個別に確認していない（定義ファイルの特定も未完了）。
- トリガー関数（`generated_plans_guard` など）は、`anon` からも実行可能な権限が付いている。PostgREST からトリガー関数は呼べないため、REST からの直接の悪用は想定しない（推定。権限の最小化は別途必要）。
- `anon`・`authenticated` に、TRUNCATE・REFERENCES・TRIGGER の権限が付与されている表がある（`org_alignment_cases`、`org_alignment_insights`、`org_alignment_shared_topics`、`org_alignment_stage_reflection_candidates` など）。TRUNCATE は RLS の対象外。PostgREST は TRUNCATE を実行しない（推定。要確認）。
- `org_alignment_stage_reflection_candidates` の `handoff_api_only`（`ALL`、`TO public`）の条件は `source_published_at IS NULL`。現在の可視行は 0 件（anon の照会）。ただし、会社の条件は持たないため、将来の権限付与の変更に依存する。

### (5) 大量入力・過剰利用・外部サービス障害への耐性 — 一部確認済み

確認済み（前回までの対応）：
- AI 系 API のレート制限（A-4：分類 37 ルート、ユーザー 10 回/分、50 回/日、IP 単位の併用）。本番で 429 と Upstash の動作を確認。Redis 障害時はメモリで代替（無制限にしない）。
- 資料添付は AI 分類外の `/api/stage1/import`（上限 20 MB）。
- 戦略データの 1 行は最大 101 KB（本番で計測）。

未確認・注意：
- AI 系 API の入力サイズの上限はない（残タスク。PoC 期間中に対応）。
- OpenAI クライアントのタイムアウトとリトライは既定値（SDK の既定：タイムアウト 10 分、リトライ 2 回）。外部障害時に、関数が長く占有される。費用はリトライで増えうる（推定）。
- 30 の AI 系ルートのうち、`maxDuration` の設定は 19 件。明示的なタイムアウトは 9 件。
- 21 のルートが、例外のメッセージ（`e.message`）を応答に含める。内部の情報（テーブル名、制約名など）が漏れうる。顧客情報の漏えいとは限らない（推定）。
- 分散環境（複数インスタンス）では、Redis 障害時のメモリ制限の実効上限が増える（残タスク 5）。

## 3. 指摘事項の区分

### PoC 開始前に対応必須

| # | 指摘 | 理由（リスクの種類） | 対応の方向 |
|---|---|---|---|
| R1 | 検証企業と実顧客データの分離（`abecbd49…` 企業に実在の利用者と見られるメンバーが含まれる。検証用の 3 アカウントのパスワードは無効、TOTP の扱いは経営者管理） | 顧客情報の混在、権限逸脱 | 検証用と顧客データを分離し、検証用アカウントの管理方法を決める（経営者判断） |
| R2 | Vercel の商用利用条件（現在 Hobby） | 契約・法務上の利用停止リスク | 事業利用の条件を確認し、必要なら契約を変更（経営者の承認） |
| R3 | 財務実績・借入条件の保存に監査ログがない | 不正・誤操作の追跡不能（データ破損時の原因特定ができない） | 保存 API と借入保存経路に監査を追加する設計（別途。PoC 前に設計と実装の判断） |
| R4 | `strategy_data` の UPDATE ポリシーが役割を見ていない（現在は権限付与がないため REST で拒否） | 一般社員による戦略の更新（権限逸脱）が、権限の付与ひとつで成立する | RESTRICTIVE な UPDATE ポリシー（admin・manager）を追加する。または UPDATE 権限を明示的に確認する |
| R5 | `anon`・`authenticated` の過剰な表権限（TRUNCATE・REFERENCES・TRIGGER。org_alignment 系） | 最小権限の違反。将来の誤設定で、全社のデータが消失しうる | 不要な権限の REVOKE（PoC 前に確認と適用） |

### PoC 期間中に管理・対応可能

| # | 指摘 | 対応の方向 |
|---|---|---|
| C-1 | AI 系 API の入力サイズ上限がない | AI 系ルートの Content-Length 上限（1 MB）。現行の機能に影響しない（対策案は `SECURITY_AUDIT_A1_A4_20261208.md` 第 10 章） |
| C-2 | OpenAI クライアントのタイムアウトとリトライが既定値 | 明示的なタイムアウトとリトライ回数を設定。費用の監視を併用 |
| C-3 | 例外メッセージを応答に含める（21 ルート） | 応答は汎用メッセージにし、詳細はサーバーのログに出す |
| C-4 | Redis 障害時のメモリ制限（分散環境の実効上限） | Upstash の監視（障害の検知）。実効の利用量の監視 |
| C-5 | `story_versions` の孤児行（297 行、会社が存在しない） | 削除はせず、原因の調査と扱いの決定（データ整合） |
| C-6 | SECURITY DEFINER 関数の残りと、全 API の会社範囲の個別の再検証 | 未確認の関数・ルートを順に確認 |
| C-7 | 既知の残タスク（GitHub 非公開化、依存 4 件、CI、CSP、鍵の手順書） | `SECURITY_AUDIT_A1_A4_20261208.md` 第 9 章のとおり |

### 将来的な改善事項

- プロンプトインジェクションへの防御の強化（キーワード検出を超える対策）。
- zod 4 への移行（依存の脆弱性の解消）。
- 企業単位の利用量管理と課金（今回の対象外）。
- トリガー関数の実行権限の最小化（REST からは呼べないため、優先度は低い）。

## 4. 未確認事項（合格とはしない）

- 全 API の会社範囲と役割制限の個別の再検証。
- SECURITY DEFINER 関数の残り（定義の確認を含む）。
- 管理職（manager）の権限範囲の API ごとの確認。
- 本番の実行時の挙動（認証済みユーザーによる RPC の呼び出しと拒否の確認。負荷試験は禁止のため、実施していない）。
- AI の出力が役割を超える情報を含まないことの確認（プロンプトインジェクションを含む）。
- 財務・借入の保存の履歴（監査ログがないため、過去の保存の追跡は不可）。

以上。

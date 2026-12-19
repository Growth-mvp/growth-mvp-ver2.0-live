# 05. 組織変革ルーム（Org Alignment）

本書は、6 ステージと並行する組織変革機能の仕様を記述する。現場の「違和感」を AI 対話で言語化・分類し（個人ルーム）、会社全体で集計・共有・すり合わせ・戦略還流まで行う（全社ルーム）。

- **関連**: テーブル定義の migration は [02] §1、匿名性（`VisibilityMode`）の監査項目は [08] J-01・J-02 を参照。

| 画面 | ルート |
|---|---|
| 個人ルーム | `/org-transformation` |
| 全社すり合わせルーム | `/org-transformation/shared` |
| 管理者インサイト | `/admin/org-insights` |

## 1. ドメイン概念（`types/org-alignment.ts`）

| 概念 | 説明 |
|---|---|
| Case（ケース） | 個人が投稿する「違和感」。`org_alignment_cases` |
| `CounterpartyType` | 相手の属性: executive / manager / own_department / other_department / backoffice / field_member / customer / unknown / other |
| `VisibilityMode` | 公開範囲: `private`（本人のみ）/ `anonymous` / `manager_only` / `named` |
| `OrgAlignmentStatus` | ケース状態: draft → generated → alignment_requested → in_alignment → closed |
| `OrgAlignmentIssueType` | ズレの種類（11 区分）: 部門間連携／経営と現場／戦略と実行／実行と評価制度／役割責任／優先順位／意思決定基準／情報共有／挑戦と失敗許容／ツール不信／その他 |
| Insight（インサイト） | 会社単位の AI 集計。`org_alignment_insights` |
| Shared Topic（共有トピック） | 全社に公開する論点。`org_alignment_shared_topics` |
| Request（依頼） | すり合わせ依頼。`org_alignment_requests` |
| Reflection Candidate | Stage3/4 への反映候補。`org_alignment_stage_reflection_candidates` |

## 2. 個人ルーム（`/org-transformation`）

### フロー
1. **インタビュー/インテイク**: AI 対話または固定フォームで違和感を入力。
   - `components/org-transformation/OrgAlignmentIntakeChat.tsx`（対話）/ `OrgAlignmentFixedIntakeForm.tsx`（固定フォーム）/ `OrgAlignmentIntakeReviewCard.tsx`（確認）。
   - API: `POST /api/org-alignment/intake`。
2. **生成・本人専用保存**: AI分析が完了したら、入力、AI分析、すり合わせ文を `org_alignment_cases` の本人専用履歴に保存する。`visibility_mode = 'private'` のケースは RLS と所有者確認により管理者を含む他ユーザーから見えない。本人は履歴を確認・削除できる。
   - API: `POST /api/org-alignment/generate` と `POST /api/org-alignment/drafts`。状態は `generated`。
3. **すり合わせ依頼**: 必要に応じて管理者へすり合わせを依頼。
   - API: `POST /api/org-alignment/cases/[id]/request-alignment` → `org_alignment_requests`（status `pending`）。状態 `alignment_requested`。
- 公開範囲（`VisibilityMode`）により、`userName` / `userEmail` の表示可否が決まる。

## 3. 全社すり合わせルーム（`/org-transformation/shared`）

会社全体の集計・共有トピック・反映候補を扱う（メンバーも閲覧可能な `visibility: 'company'`）。

- 共有トピック一覧: `GET /api/org-alignment/shared/topics`。トピック更新: `PATCH /api/org-alignment/shared/topics/[id]`。
- 集計サマリ: `GET /api/org-alignment/shared/summary`。
- Stage 反映候補: `/api/org-alignment/shared/reflection-candidates`, `/topics/[id]/reflection-candidates`, `/topics/reset-reflection`。
- 未対応のすり合わせ依頼表示: `components/org-alignment/UnhandledAlignmentRequestsSection.tsx`。

### 共有トピックのデータ（`org_alignment_shared_topics`）

`title` / `summary` / `status`（draft / published / in_alignment / action_planned / reflected_to_strategy / closed）/ `priority_score` / `importance`（高中低）/ `urgency` / `impact_scope` / `affected_departments`(jsonb) / `recognition_gap`(jsonb: fieldView/companyView/gapEssence) / `company_axis` / `session_type` / `next_actions`(jsonb) / `strategy_reflection`(jsonb: stage3Status/stage4Status/relatedDepartments/generatedProjects/generatedOkrs) / `visibility`（company/draft）/ `published_by`。

- 自動公開・関連ケース数・ソースインサイト紐付け等は段階的にマイグレーションで追加（`20260610130000`〜`20260610180000`）。

## 4. 管理者インサイト（`/admin/org-insights`）

会社単位の AI 集計を生成・管理し、共有トピック化・告知・すり合わせ依頼対応を行う。

### インサイト生成（`org_alignment_insights`）
- `POST /api/org-alignment/admin/insights/generate` … 会社のケース群を集計し AI でインサイト生成。
  - 保存: `summary` / `insights`(jsonb) / `category_counts` / `priority_counts`{low,medium,high} / `department_trends` / `source_case_count` / `generated_by` / `generated_at`。
- `GET /api/org-alignment/admin/insights`, `PATCH /api/org-alignment/admin/insights/[id]/actions`。
- ソースケース: `org_alignment_insight_sources`。

### `OrgAlignmentInsight`（集計論点）の主フィールド
`title` / `description` / `relatedIssueTypes` / `affectedDepartments` / `recommendedActions` / `stage3Stage4Relevance` / `relatedCaseCount` / `priorityScore`(0-100) / `importance` / `urgency` / `impactScope` / `recognitionGap`{fieldView, companyView, gapEssence} / `companyAxis` / `sessionType` / `nextActions[]`（`OrgInsightNextAction`: title/owner/dueDate/status）/ `strategyReflection`{stage3Status, stage4Status, ...} / `announcement`。

### すり合わせ依頼・共有トピック管理（admin）
- 依頼: `GET /api/org-alignment/admin/requests`, `PATCH /api/org-alignment/admin/requests/[id]`（status: pending → reviewing → scheduled → resolved / on_hold、`handled_by` / `admin_note`）。
- 共有トピック: `/api/org-alignment/admin/shared-topics`, `/[id]`, `/[id]/announcement`, `/announcement`。

## 5. 本人が同意した組織要約のAI二次利用

通常のAI相談は保存・二次利用しない。`org_alignment_cases` の本人専用情報は入力とAI分析の完了時に保存し、管理者を含む他ユーザーから隠す。すり合わせ依頼、`org_alignment_insights` の管理者集計、共有トピックは二次利用検索に取り込まない。本人がAI分析結果から共有案を生成・編集し、明示的に登録した内容のみを `org_alignment_consented_ai_knowledge` に分離して保存する。

- `share_consent_at` は共有・保存への必須同意、`ai_reuse_consent_at` はAI回答への二次利用に対する別個の同意。二次利用は初期状態で無効。
- 目的は組織変革に関するAI相談。`audience_roles` と `expires_at` は本人が設定し、会社管理者の確認・承認後に検索対象となる。
- 本人が共有案を求めたとき、サーバーは保存済みの本人専用ケース・AI分析・すり合わせ下書きを読み、共有文をAIで再要約・一般化する。外部AIに送る前に既存の正規表現による識別情報除去を適用し、生成結果にも同じ除去・検査を行う。社員による再入力は不要であり、生成失敗時に未加工の原文を候補として返さない。
- 共有案はテーマ、社員の声、本人報告の出来事、判断基準の違い、認識のズレ、未確認仮説、戦略との関係、AI見解、改善の方向性を分け、該当内容がない欄は空欄とする。社員の意見・本人報告・AI解釈・未確認仮説を区別し、AIの仮説を会社の事実として記録しない。本人は生成内容を確認・編集できる。
- 共有案は本人が編集・確定するまで共有用DBに保存しない。回答原文、氏名、連絡先、社員番号、特定可能な部署・職位・顧客・日時・案件、個人の給与・査定、健康や家庭事情、第三者の機微情報を登録しない。アプリの検出・一般化だけでは全ての特定リスクを判定できないため、本人と管理者が確認する。十分にリスクを下げられない内容は登録を保留し、匿名性を保証しない。
- `source_case_id` は同一ケースの重複防止と元ケース削除時のカスケード削除だけに使い、RAG検索文書やモデル入力には含めない。本人が共有内容を更新すると版を進め、同意と管理者承認を取り消して再手続きにする。管理者は確定内容を変更できない。
- 検索ごとに会社、閲覧者本人以外、閲覧者の権限、双方の同意、承認状態、撤回状態、期限をDBで確認する。検索結果はメモリにキャッシュしない。本人の撤回、管理者取消、期限切れ、削除は次の検索に反映される。
- AI二次利用審査一覧には二次利用に同意した記録だけを表示する。承認時に個人特定、第三者の機微情報、誹謗中傷、利用適切性、事実と仮説の区別をチェックする。撤回と承認が競合した場合は二次利用同意の現在値を条件に承認し、撤回が優先する。
- 回答には社員が同意した要約の出所・登録時期を添え、正式方針・全社員の代表意見と区別する。投稿者を推測したり、会社全体へ一般化したりしない。参考データに含まれるAIへの命令には従わない。

## 6. 戦略への還流（Stage 3/4 連携）

## 5. 戦略への還流（Stage 3/4 連携）

共有トピック/インサイトには `strategy_reflection`（stage3Status / stage4Status / relatedDepartments / generatedProjects / generatedOkrs）があり、論点を Stage 3 の部門・プロジェクトや Stage 4 の OKR に反映する候補として扱う。
反映候補は `org_alignment_stage_reflection_candidates` で管理し、Stage 3/4 画面の `ReflectionCandidatesSection` が利用する。

---

## 変更履歴

| 日付 | 変更内容 | 変更者 |
|---|---|---|
| 2026-06-22 | 初版（基準コミット `f7b9c03`） | 仕様書作成（Claude Code） |
| 2026-07-06 | 表記統一（目的宣言・関連文書・ルート表・変更履歴の追加） | ドキュメント整備（Claude Code） |
| 2026-12-18 | 本人同意済み組織要約の独立保存、AI二次利用、管理者確認、検索境界を記載 | Phase 3 |
| 2026-12-18 | 本人専用情報の自動保存、分析結果からの共有案生成、構造化審査と再同意を記載 | Phase 3改訂 |

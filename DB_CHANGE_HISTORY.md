# DB 変更履歴

本番 Supabase への適用状況を記録する。適用は石原が SQL Editor で行い、適用後にこの表を更新する。

| 日付 | 対象 | 内容 | ファイル | 本番適用 | 切り戻し |
| --- | --- | --- | --- | --- | --- |
| 2026-12-20 | 会社ナレッジの一段階承認（PR #98、commit `acec0beb`）：管理者の登録操作で親資料（要約・メタデータ）を承認する。詳細チャンクは自動安全判定 `safe` か管理者確認済みの場合に、承認済み親資料とともに検索対象。`held` は確認済みでも検索対象外。効果開始日の未確認（NULL）を許容。アンケート集計の旧データ互換、評価基準の対象範囲、人数・文字数の制約、承認期間の重複防止（23P01 は 409 の業務競合として処理）、承認・保存・検索の各RPCは service_role のみ実行可 | `supabase/migrations/20261221000100_company_knowledge_one_step_approval.sql`（SHA-256 `b87ddffaebfeaa873fe8ac3a2cb84a4c93193fd52d6a28ec9a388e58bd3a7b29`、LF版、PR head と一致）。適用SQL（migration 本文＋移行履歴 INSERT、1トランザクション）：`apply.sql`（SHA-256 `aaa1e3d48fbcda5801249221e4af204bf29acd94d60b2965374fd4797965afb4`、作業端末の一時フォルダ）。事前確認 `supabase/manual/20261221_company_knowledge_precheck.sql`（SHA-256 `3f201826…`）、事後確認 `supabase/manual/20261221_company_knowledge_postcheck.sql`（SHA-256 `4c5add6a…`）、復旧計画 `supabase/manual/20261221_company_knowledge_recovery.md` | 本番適用済み（2026-12-20 13:57頃、作業端末の時刻。作業指示に基づき `backup-prod.ps1 -Mode Apply`、`apply.sql` を SHA-256 照合のうえ1トランザクションで実行、`COMMIT`、終了コード 0）。適用前バックアップ `prepr98-companyknowledge-20261220-135056`（暗号化、往復検証 True、ロール取得 True、Verify の hash_match True、エントリ 1215、暗号化ファイル SHA-256 `0eb521efe87f303252eacc8b3cc8a86fdae96bed2a9b1d19d6ca095d864322cd`）。適用直前の事前確認（同日再実行）：必須項目・追加項目すべて 0 件、承認済み 1・下書き 1・既存チャンク 10（すべて確認済み）、非アイドルの API セッション 0。事後確認 PASS：承認済み 1・下書き 1（適用前と同じ）、必須制約 3 件 validated、違反 0（survey・件数・評価対象範囲・承認期間の重複）、`chunks_held` 0、`chunks_safe` 0、既存の確認済みチャンク 10 件は互換のため検索対象のまま、検索関数に held 除外と safe・確認済み規則あり。権限：承認・保存・検索RPC は service_role のみ実行可（anon・authenticated 不可）、トリガー関数は API から実行不可、両表 RLS 有効 | 切り戻しSQLは未作成。復旧は `20261221_company_knowledge_recovery.md` の手順に従う（前方修正 migration は別途承認）。全体の巻き戻しはデータ保全の承認が必要。held・safe・reviewed の一括変更は行わない |
| 2026-12-19 | 本番適用済み（2026-12-19 20:15頃、作業端末の時刻。石原正博の承認）：会社ナレッジの意味単位チャンク保存（`20261219000100`）と、アンケート集計の再編集用 `survey_metrics` 列（`20261220000100`）。追加分類 `internal_regulation` / `other_internal_material`、`company_knowledge_item_chunks`（原本・未承認候補を保存しない）、確認済みフラグ、内容版番号、会社・対象ロール・確認済み職種/等級・承認・期間・期限をDB側で照合する検索RPC。資料とチャンクの原子的な保存/更新RPC、版照合と未確認チャンクを拒否する承認RPCを含む。`survey_metrics` は `authenticated` に参照権限を付与せず（テーブル全体の SELECT を取り消し、survey_metrics 以外の列だけを列単位で付与）、閲覧は会社ナレッジ管理者API（service_role）に限定。既存の会社ナレッジ表とRLSを前提とし、既存STAGE1〜6や組織変革ルームを変更しない | 個別: `supabase/migrations/20261219000100_company_knowledge_chunks.sql`（SHA-256 `e1f46df1…`、LF版）、`supabase/migrations/20261220000100_company_knowledge_survey_metrics.sql`（SHA-256 `7101ce44…`、LF版）。適用SQL: `supabase/manual/20261219_20261220_company_knowledge_apply.sql`（SHA-256 `01ec16dc10d2833152a21f80e446608a1e12c253f87915c58560fa463ae7f438`、LF版、GitHub 原本と一致、1トランザクション。移行履歴 2 件を同じ SQL で記録、`INSERT 0 2`、COMMIT）。事前確認: `supabase/manual/20261219_20261220_company_knowledge_precheck.sql`（同日再実行、基盤 `20261218000100` のみ適用済み、新規2本未適用、既存件数 0）。事後確認: `supabase/manual/20261219_20261220_company_knowledge_postcheck.sql`（9項目すべて期待どおり） | 適用済み。直前バックアップ `prephase4-companyknowledge-20261219-201040`（暗号化・往復検証 True・ロール取得 True・Verify のハッシュ一致 True・エントリ 1159）。適用後確認：移行履歴 2 件、survey_metrics（jsonb）と content_version（integer）、authenticated の survey_metrics 参照 false、authenticated が参照できない列は survey_metrics の 1 列のみ、service_role の survey_metrics 参照 true、chunks テーブル RLS 有効・authenticated 権限なし・service_role 全権限、関数 4 件（authenticated 実行不可、service_role 実行可）、種別制約 6 種、既存ポリシー 1 件、会社ナレッジ件数 0 件（変更なし）。main の会社ナレッジ取得は service role 経由（`ask-ceo-agent` の `getSupabaseAdmin()`）で、取得列 25 件は authenticated でも読めることを確認 | 未実行。切り戻し SQL: `supabase/manual/20261219_20261220_company_knowledge_rollback.sql`（chunks・survey_metrics・content_version を削除するため、実行には石原の承認とデータ保全が必要。直前バックアップからの復元も代替手段） |
| 2026-12-19 | 本番適用済み（2026-12-19 10:31頃、作業端末の時刻。石原正博の承認）：会社別ナレッジ（承認済み方針・評価基準・匿名化した集計、`company_knowledge_items` 新規。`user_company_profiles` に等級・対象確認の列とトリガーを追加）、組織変革ルームのAI共有（`org_alignment_consented_ai_knowledge` 新規、本人の同意・管理者承認つき）。`org_alignment_cases` の UPDATE・DELETE で private を管理者から除外（SELECT は本番のまま、作成者・所有者のみ）。PR #94・#95 | `supabase/migrations/20261218000100_company_knowledge.sql`、`20261218000200_org_alignment_consented_ai_knowledge.sql`、`20261218000300_org_alignment_private_case_guard.sql`、`20261218000400_org_alignment_consented_content_v2.sql`。事前確認 `supabase/manual/20261218_org_alignment_consent_release_precheck.sql`、事後確認 `20261218_org_alignment_consent_release_postcheck.sql`、切り戻し `20261218_org_alignment_consent_release_rollback.sql`（新規表・列にデータがあれば中止）。12/15 分の存在確認 `supabase/manual/20261215_org_alignment_private_draft_existence_check.sql`（再適用しない） | 適用済み（承認に基づき `backup-prod.ps1 -Mode Apply`、LF版の一時コピーをSHA-256照合のうえ1件ずつ適用。対象コミット `be9c7b39`（PR #95）。各 migration は `BEGIN … COMMIT`）。① 20261218000100 COMMIT・終了コード0、② 20261218000200 COMMIT、③ 20261218000300 COMMIT、④ 20261218000400 COMMIT。適用前バックアップ `prerelease-orgconsent-20261219-20261219-101856`（暗号化、往復検証 True、ロールダンプ True、1,113エントリ、暗号化ファイル SHA-256 `A946FB49…CEA1C1`）。適用直前確認：接続先は検証企業レコードの存在を確認、対象4本は未適用、事前確認22件OK・NG 0、実行中のAPIセッション 0、GitHub原本とLF版ハッシュ一致、0300に FOR SELECT なし。事後確認 Q1〜Q8 すべて期待どおり：新規表2件・RLS有効、company_knowledge_items は authenticated の SELECT のみ、consented は service_role のみ（anon・authenticated・PUBLIC の権限なし）、プロフィール追加列3件、トリガー2件有効、トリガー関数は API から実行不可、既存ケースの SELECT は作成者・所有者のみ（管理者条件なし）、UPDATE・DELETE は private を管理者から除外、共有表の追加列4件（NOT NULL 3件）、件数は cases 10・private 1・下書き 1・profiles 6 で適用前と同じ、新規表は0件。service_role には Supabase の既定権限（REFERENCES・TRIGGER・TRUNCATE を含む）が残る（API 利用者には付与なし）。移行履歴：Q9 で4件のみ登録（`INSERT 0 4`、COMMIT）。既存の履歴は変更していない。 | 切り戻し SQL あり（承認が必要）
| 2026-12-15 | 新規（適用済み）：すり合わせ文の本人用下書き。`org_alignment_cases.private_alignment_draft` 列（jsonb）、`visibility_mode` に `private` を追加し `private` は未依頼（`status = generated`）のみ、`private_alignment_draft` の挿入・変更は service_role 以外を拒否するトリガー、保存RPC `org_alignment_save_private_draft`（service_role のみ実行可、本人・会社・所有者を検証）、依頼RPC `org_alignment_create_request` の差し替え（保存済みケースを同じ行で依頼に使う。依頼時も下書きは本人の行に残す） | `supabase/migrations/20261215000100_org_alignment_private_draft_persistence.sql`（SHA-256 `089db705…`、LF版）、`supabase/migrations/20261215000200_org_alignment_private_draft_guards.sql`（SHA-256 `00eff6dd…`、LF版）。事前確認 `supabase/manual/20261215_org_alignment_private_draft_precheck.sql`、事後確認 `_postcheck.sql`、切り戻し `_rollback.sql`（私的な下書きが1件でも残っていれば中止。依頼RPCは元の定義 `20261205000000` に戻す） | 適用済み（2026-12-15、`backup-prod.ps1 -Mode Apply`、LF版の一時コピーでハッシュ照合後に適用。各 migration は `BEGIN … COMMIT`）。適用前バックアップ `privdraftpre-20261215-20261215-141429`（暗号化、往復検証 True、ロール True、1,108エントリ）。事前確認：列なし、CHECK は既存の3値、RPC・トリガーなし、依頼RPCのオーバーロード 2、anon の表権限 0、所有者表あり、`private` の行なし。事後確認 PASS：列あり、CHECK に private を含む、private の状態制約あり、トリガー有効（O）、保存RPC は service_role のみ実行可（authenticated・anon・public は不可）、依頼RPC は service_role のみ、トリガー関数は API から実行不可、anon の表権限 0、下書きの件数 0。本番では書込み確認は行っていない（検証用の新規データを作らないため）。隔離環境（`verify/local-stack`）で確認：本人の直接更新は 403、会社管理者の直接更新は 0 行、本人の読み取りは可・管理者の読み取りは不可、保存RPCの直接実行は 403、保存APIの本人成功・他人拒否・未認証 401、依頼での同一ケース利用と重複防止、依頼後の下書き保持と `alignmentDraft` の除外、切り戻しの拒否と削除後の復元、再適用 | 切り戻し SQL あり（下書きが残れば中止）。下書きの削除は別承認 |
| 2026-12-14 | 新規（適用済み）：STAGE5 プロジェクトミーティングの議事録表 `stage5_project_meetings`（RLS 有効、anon・authenticated に権限なし、service_role のみ。API 経由で作成者・参加者を判定）。PR #87（旧 #85）の一部 | `supabase/migrations/20261214120000_stage5_project_meetings.sql`（SHA-256 `78ee6677…`、LF版）。事前確認 `supabase/manual/20261214_stage5_project_meetings_precheck.sql`、事後確認 `_postcheck.sql`、切り戻し `_rollback.sql`（議事録が1件でもあれば中止）。承認文の `20261114120000` は記載ミスで、実ファイルは `20261214120000` | 適用済み（2026-12-14、承認に基づき `backup-prod.ps1 -Mode Apply`、1トランザクション、ハッシュ照合）。適用前バックアップ `stage5pre-20261214-20261214-174227`（暗号化、平文 SHA-256 `4b6575ec…`、往復検証 True、ロール True、1,098エントリ）。事前確認：表なし、参照先あり、API ロール 3。事後確認 PASS：表あり、RLS 有効、anon・authenticated の SELECT なし、service_role の SELECT・INSERT・UPDATE あり・DELETE なし、行数 0、索引 3。PostgREST 経由の検証は未実施。隔離 DB（PGlite）で検証済み：適用、anon・authenticated の SELECT 不可、service_role の SELECT・INSERT・UPDATE のみ（DELETE 不可）、RLS 有効、確定版で元メモが空であること、非オブジェクトの minutes の拒否、行ありの切り戻しの拒否、行なしの切り戻し、再適用。テスト `lib/stage5/projectMeetingSchema.test.ts` で確認 | 切り戻し SQL あり。機能フラグを外して画面と API を閉じ、テーブルは残す（削除は別承認） |
| 2026-12-12 | 本番適用：API権限の縮小（PR #81）。対象は、本番で anon に実効権限があった `org_alignment_cases`・`org_alignment_insight_sources`・`org_alignment_insights`・`org_alignment_requests`・`org_alignment_shared_topics`・`org_alignment_stage_reflection_candidates` の6表と、それらが所有する public シーケンス、publicトリガー関数20件（関数自体は残し、API・PUBLICのEXECUTEのみ剥奪。`touch_updated_at` は未接続）、postgres が作る public の既定ACL のanon権限。`supabase_admin` の既定ACL、`rls_private`、全スキーマのPUBLIC既定EXECUTE、RLSポリシー、トリガーの定義・有効状態は変更なし。移行履歴 `20261212000100` を記録 | `supabase/migrations/20261212000100_api_role_privilege_hardening.sql`（SHA-256 `3e47fac5…`、LF版）。事前確認 `supabase/manual/20261212_api_role_acl_precheck.sql`、事後確認 `supabase/manual/20261212_api_role_acl_postcheck.sql` | 適用済み（2026-12-12、承認に基づき `backup-prod.ps1 -Mode Apply`、1トランザクション、ハッシュ照合）。適用前バックアップ `prefinal-apirole-20261212-20261212-133527`（暗号化、往復検証 True、ロール True、1,098エントリ）。事後確認 PASS 6件（anon実効権限なし、既定ACLにpublic anon権限なし、トリガー接続19/19・有効、関数20/20でAPI・PUBLICのEXECUTEなし）。6表の authenticated・service_role の実効権限、RLS（対象表は有効）、ポリシー数97、有効なpublicトリガー28件は適用前と同じ。隔離環境（PostgreSQL 17、非superuserのpostgres）で同じ手順を事前検証済み。組織変革ルームの実利用者による確認は未実施（検証用アカウントなし） | 本件用の切り戻しSQLは作成していない。anon の権限を再付与しない。戻す必要がある場合は、補償 migration を別途承認のうえ作成する |
| 2026-12-12 | 本番適用：STAGE4 草案反映のサーバー専用RPC（`public.stage4_use_draft_verified` を新規作成し、`service_role` のみ実行可）。旧 `public.stage4_use_draft` は全API roleの実行権限を取り消し。移行履歴 `20261211000100` を記録。署名検証済みの草案反映だけがサーバー経由で新RPCを呼ぶ。`stage4_plan_documents` のトリガー3件・RLS 4表は変更なし | `supabase/migrations/20261211000100_stage4_use_draft_service_rpc.sql`（SHA-256 `83fd3ce8…c597`）。事前確認・事後確認 `supabase/manual/20261211_stage4_rpc_release_precheck.sql` | 適用済み（2026-12-12、承認に基づき `backup-prod.ps1 -Mode Apply`、1トランザクション、ハッシュ照合）。適用前バックアップ `prestage4rpc-20261212-20261212-075515`（暗号化、往復検証 True、ロール True、1,096エントリ）。事後確認すべて期待どおり（新RPC: owner postgres・SECURITY DEFINER・search_path 設定・EXECUTE は service_role のみ。旧RPC: anon・authenticated・service_role のEXECUTEなし）。STAGE4 の停止はなし。旧RPCからの草案反映は新アプリ反映までの間、権限エラーで失敗する（書込みは発生しない） | 旧 `stage4_use_draft` に authenticated の EXECUTE を再付与しない。本件用の切り戻しSQLは作成していない。`supabase/pending/20261113_stage4_use_draft_rollback.sql` は 40001 を含むため実行しない。DB を戻す必要がある場合は、補償 migration を別途承認のうえ作成する |
| 2026-12-10 | 新規：還流課題の対応方法と処理履歴。`org_alignment_stage_reflection_candidates` に処理状況（状態 `closed` を追加）・対応方法・判断理由・担当・期限・決定者・決定日時の列を追加。履歴表 `org_alignment_stage_handoff_events` を新規作成（RLS 有効、service_role のみ）。関数 `org_alignment_dispose_stage_handoff`・`org_alignment_reopen_stage_handoff` を新規作成。送信関数 `org_alignment_send_stage_handoff` を変更（処理済みの候補も、公開版が変わったときは未処理に戻す）。既存の行は書き換えない | `supabase/migrations/20261210010000_stage_handoff_disposition.sql`。事前確認 `supabase/manual/20261210_stage_handoff_disposition_precheck.sql`、事後確認 `20261210_stage_handoff_disposition_postcheck.sql`、切り戻し `20261210_stage_handoff_disposition_rollback.sql` 適用済み（2026-12-10、石原が Supabase SQL Editor で実行。事前確認→適用→事後確認の順。移行履歴 `20261210010000`（`stage_handoff_disposition`）を記録済み）。事後確認：全RPCの存在・RLS とセキュリティは正常、追加列6件、履歴テーブル作成済み、候補の内訳は pending 2・accepted 1・rejected 8・closed 0、events 0。既存データ11件の件数に変化なし。適用前に隔離 DB で、適用→RPC 検証16項目（全件通過、切り戻し後の残存データなし）→切り戻し（closed 候補がある場合に中止することを確認）→再適用→事後確認を実施済み `supabase/manual/20261210_stage_handoff_disposition_rollback.sql`（処理済みの候補・履歴がある場合は中止する。実行には承認が必要） |
| 2026-12-09 | 本番適用：GPT-Live 予約（`gpt_live_reserve`）。引数 `p_allow_partial boolean default false` を追加。既定の false は従来の判定（残りが足りなければ拒否、予約は要求量のまま）で、旧アプリの10引数の呼び出しは従来どおり。true の新アプリだけが残り利用時間の範囲で予約する（1分未満は開始しない）。2026-12-10 の未適用の行の内容（引数なし版）は、この版に置き換え済み | `supabase/manual/20261210_gpt_live_reserve_remaining_apply.sql`（SHA-256 `5c40c0f6…926cd`）。切り戻し `20261210_gpt_live_reserve_remaining_rollback.sql` | 適用済み（2026-12-09、承認に基づき `backup-prod.ps1 -Mode Apply`、1トランザクション、ハッシュ照合）。適用前の新規バックアップ `prerelease-gptlive-20261211-20261209-175159`（rls_private を含む。往復検証 True、ハッシュ一致、スキーマ5）。適用後確認（読み取りのみ）すべて期待どおり。旧10引数の RPC を REST 経由で呼び、`forbidden`（書込みなし）を確認 | `supabase/manual/20261210_gpt_live_reserve_remaining_rollback.sql`（記録が残るため、実行には承認が必要） |
| 2026-12-09 | 本番適用：GPT-Live 精算の区別（`gpt_live_settle` の記録）、暫定精算（`gpt_live_settle_provisional`、新規）、列の追加（`last_heartbeat_at`、`close_refused_count`、`close_refused_first_at`、`settlement_basis`。すべて null または既定値）。既存の表の行は変更していない | `supabase/manual/20261211_gpt_live_settlement_basis_apply.sql`（SHA-256 `9b078557…80b4`）。事前確認 `20261211_gpt_live_v2_precheck.sql`、事後確認 `20261211_gpt_live_v2_postcheck.sql` | 適用済み（2026-12-09、承認に基づき `Apply`、1トランザクション、ハッシュ照合）。事後確認すべて期待どおり（関数・列・実行権限（service_role のみ）・行数 settled=19、unconfirmed=3 は変化なし） | `supabase/manual/20261211_gpt_live_settlement_basis_rollback.sql`（列は記録を残すため削除しない。実行には承認が必要） |
| 2026-12-06 | 7関数（stage4_plan_documents_guard、stage3_confirm_strategy_book、org_alignment 系5関数） | 業務上の競合を SQLSTATE 40001 から PT409 に変更（PostgREST の無限再試行対策）。本文のエラーコード以外は変更しない | `supabase/migrations/20261206000000_pt409_business_conflict_codes.sql` | 適用済み（2026-12-06、石原が実行。PR #36 で main に反映） | `supabase/manual/20261206_pt409_rollback.sql`（40001 に戻すため最終手段） |
| 2026-12-06 | 同上 | 適用前確認・適用後確認・CPU 測定・移行履歴の確認・1行確認（`20261206_pt409_summary_check.sql`） | `supabase/manual/20261206_pt409_precheck.sql`、`_postcheck.sql`、`_cpu_check.sql`、`20261206_migration_history_check.sql`、`20261206_pt409_summary_check.sql` | 読み取りのみ | — |
| 2026-12-06 | pending（未適用） | stage4 / stage3 の関数定義を PT409 に変更（20261110、20261112、20261113）。本番に反映済みの定義と同じ内容 | `supabase/pending/` | 未適用（本番の定義は migration `20261206000000` で反映済み） | — |
| 2026-12-06 | PR #35 財務実績 DB ガード（トリガー stage5_finance_actual_entries_guard、関数2つ） | 認証済みの直接書き込みで財務実績を変えることを拒否し、API 経由に限る。既存行は書き換えない | `supabase/manual/20261206_stage5_finance_guard_apply.sql`（本文は `supabase/pending/20261206_stage5_finance_actuals_guard.sql` と同一）。移行履歴 `20261206000100` | 適用済み（2026-12-06、石原が実行） | `supabase/manual/20261206_stage5_finance_guard_rollback.sql` |
| 2026-12-06 | 同上 | 適用前確認・適用後確認・1行確認・CPU 比較の SQL | `supabase/manual/20261206_stage5_finance_guard_precheck.sql`、`_postcheck.sql`、`_summary_check.sql`、`_cpu_check.sql` | 読み取りのみ | — |
| 2026-12-08 | strategy_data（STAGE6 借入の drawMonth 検証） | 借入の drawMonth を 1〜12 の整数または null に限定するトリガー（`trg_stage6_new_loan_draw_month_guard`）と関数2つ。既存行は書き換えない。変更時のみ検証 | `supabase/migrations/20261210000000_stage6_draw_month_guard.sql`（テスト `.test.ts`）。移行履歴 `20261210000000` | 適用済み（2026-12-08、経営者の承認後に Claude が `backup-prod.ps1 -Mode Apply` で SHA-256 照合のうえ実行。PR #58 squash `658b28e9` で main に反映） | `supabase/manual/20261210_stage6_draw_month_rollback.sql` |
| 2026-12-08 | 同上 | 事前確認（無効値の読み取り）・事後確認（トリガーと実行権限）の SQL | `supabase/manual/20261210_stage6_draw_month_precheck.sql`、`_postcheck.sql` | 読み取りのみ（`backup-prod.ps1 -Mode Query`、読み取り専用を強制） | — |
| 2026-12-09 | 新規：表 `gpt_live_sessions`、関数 `gpt_live_reserve`・`gpt_live_bind_session`・`gpt_live_settle`（GPT-Live の利用枠・同時接続・精算）。要求ID（利用者ごとに一意）で再送を一度だけ計上。所属を関数内でも確認。精算は OpenAI の session.closed の最終利用量で行い、確認できなければ予約のまま計上。既存の表は変更しない。適用は 1 トランザクション | `supabase/manual/20261209_gpt_live_quota_apply.sql`（SHA-256 `868adba1…4cea`）。適用前確認 `20261209_gpt_live_quota_precheck.sql`（本番で読取りのみ実施済み：既存の関数・表なし、衝突なし）。適用後確認 `20261209_gpt_live_quota_postcheck.sql` | 未適用（本番は未承認。ローカルの隔離 DB で切り戻し→適用→適用後確認を実施済み。実 PostgreSQL 17 で並列試験 12/12、16 でも 12/12） | `supabase/manual/20261209_gpt_live_quota_rollback.sql`（記録が消えるため、実行前に承認が必要） |
| 2026-12-09 | 本番適用（承認済み）：GPT-Live 利用枠（表・関数の新規作成）。適用前に新規バックアップ `gptlive-prerelease-20261209-111740`（rls_private を含む。往復検証・SHA 一致・隔離 PostgreSQL 17 への復元で、ポリシー 97・RLS 表 62・rls_private 参照ポリシー 8 を確認）を取得。適用後確認（読み取りのみ）すべて期待どおり | `supabase/manual/20261209_gpt_live_quota_apply.sql`（SHA-256 `868adba1…4cea`、1 トランザクション） | 適用済み（2026-12-09、承認に基づき Apply モードで実行。既存の企業 14・所属 19 は変化なし） | `supabase/manual/20261209_gpt_live_quota_rollback.sql`（記録が消えるため承認が必要） |
| 2026-12-09 | 本番：pg_cron 1.6・pg_net 0.14 の導入、Vault に `gpt_live_sweep_secret` を登録（値は記録しない・Vercel の Production 環境変数 `GPT_LIVE_SWEEP_SECRET` と同じ値）、定期ジョブ `gpt-live-sweep`（5 分ごと、Vault から秘密値を読む） | 導入: `supabase/manual/20261209_gpt_live_sweep_job.sql`（SHA-256 `ba2f34e1…8ad8b92`）。秘密値の登録は一時ファイルで実施し、ファイルは削除済み | 適用済み（2026-12-09、承認に基づく）。初回の実行で HTTP 200（処理 0 件） | `select cron.unschedule('gpt-live-sweep');` |
| 2026-12-10 | 関数 `gpt_live_reserve` の変更：残り利用時間の範囲で予約する（残りが1分未満は開始しない。予約量は `reserved_seconds` に記録し、関数の引数と戻り値は変えない） | `supabase/manual/20261210_gpt_live_reserve_remaining_apply.sql` | 置き換え済み（引数の追加を含む版を上の 2026-12-09 の行で適用。この行の内容は適用されていない） | `supabase/manual/20261210_gpt_live_reserve_remaining_rollback.sql` |
| 2026-12-08 | strategy_data（R4：UPDATE の役割制限）・anon/authenticated（R5：TRUNCATE・REFERENCES・TRIGGER の剥奪）・fn_is_company_admin（作成者の条件の削除） | 直接更新は、権限（UPDATE なし）とポリシー（`strategy_data_update_role_guard`、RESTRICTIVE・admin/manager）で二重に拒否。org_alignment 6 表から TRUNCATE・REFERENCES・TRIGGER を剥奪（144→108 権限）。`fn_is_company_admin` は作成者の条件を除く（作成者 10 件は全件 admin）。既存の RPC の実行権限と組織変革ルームの CRUD は維持。データは変更していない | `supabase/manual/20261208_final_security_hardening.sql`（適用 SQL、SHA-256 `d276b55e…`）、`supabase/manual/20261208_final_security_hardening_rollback.sql`（切り戻し） | 適用済み（2026-12-08、経営者の承認後に Claude が `backup-prod.ps1 -Mode Apply` で SHA-256 照合のうえ実行。適用前バックアップ `prefinalsec-20261208-20261208-113509`。隔離環境で適用・テスト・切り戻しを確認） | `supabase/manual/20261208_final_security_hardening_rollback.sql`（適用前の権限・ポリシー・関数定義を、ハッシュ一致で復元することを確認済み） |

## 本番適用の結果（STAGE6 drawMonth 検証・2026-12-08）

- 直前バックアップ：`prestage6drawmonth-20261208-20261208-085903`。往復検証 True、ロールダンプ True、平文 SHA-256 一致、TOC 1061 エントリ。
- 事前確認：`csv_finance_data` は jsonb。無効な drawMonth は 0 件。
- 適用：`ee1ef7ec…057170`（PR #58 head `9aa3d3c0` の migration と一致）。`BEGIN`〜`COMMIT` 成功。`DROP TRIGGER IF EXISTS` の NOTICE は想定内。
- 事後確認：トリガー有効（`O`）。`stage6_finance_plan_from_csv` と `guard_stage6_new_loan_draw_month` は `anon`・`authenticated` とも実行不可。
- 移行履歴：`20261210000000`（`stage6_draw_month_guard`）を 1 行記録。適用後に、同じ Apply モードでハッシュ照合のうえ追加。
- 既存行の書き換え・削除は行っていない。
- main：`658b28e9`。Vercel は success。

## 本番適用の結果（PT409 移行）

| 指標 | 適用前 | 適用後 |
| --- | --- | --- |
| CPU 使用率 | 79.78％ | 3.15％（削減率 96.05％） |
| set_config の実行頻度 | 約1,591回／秒 | 0回／秒 |
| ロールバック増加（約52秒間） | — | 0回（同期間の正常コミット 28回） |
| ネットワーク転送量 | 506KB/s | 32.5KB/s |
| DB 接続数 | 14 | 6 |
| メモリコミットメント | 1.28GB（SEVERE） | 1.23GB（WARNING） |
| CPU 高負荷警告 | あり | 消失 |

- Compute 増強、DB 再起動、接続の強制終了は実施していない。
- メモリ警告（WARNING）は継続観察とし、現段階では Compute 増強を行わない。

## 本番適用の結果（PR #35 財務実績 DB ガード）

- 確認結果：関数1・関数2・トリガー（有効）・移行履歴 `20261206000100` はいずれも存在・記録済み。戦略の件数は 12 件で、適用前後で変化なし。
- 測定（2026-12-06、UTC）：

| 時刻 | xact_commit | xact_rollback | set_config 実行回数 |
| --- | --- | --- | --- |
| 04:35:17（適用前） | 41,070,186 | 1,305,527,339 | 1,305,391,606 |
| 04:39:13（適用後） | 41,070,394 | 1,305,527,340 | 1,305,391,606 |

- 約236秒間の増加：正常コミット 208 回、ロールバック 1 回、対象 set_config 0 回。異常な再試行は再発していない。
- 本番 UI の動作確認は未実施（残課題）。

## 注意

- 40001 を含む旧 rollback（`supabase/pending/20261113_stage4_use_draft_rollback.sql`、`supabase/manual/20261204_org_alignment_manual_topic_creation_rollback.sql`）は、PT409 の移行後に実行しない。冒頭に警告を付けてある。
- 財務ガードの切り戻し（`20261206_stage5_finance_guard_rollback.sql`）は、財務実績の書き換えを API 以外の経路でも止められなくなる。実行は石原の承認を得てから。
- 財務ガードの適用後は、STAGE4・STAGE5 で実績を登録し、実績を変えない通常の戦略保存が失敗しないことを本番 UI で確認する（残課題）。

## 2026-12-07 PHASE1 本番検証（検証用企業への書込み）

| 項目 | 内容 |
|---|---|
| 対象 | 検証用企業「PHASE52B2検証用」（company_id `f8563201-a0e0-4579-9965-2fb55819cdf2`）のみ。実顧客企業・他企業への書込みなし |
| 変更内容 | `strategy_data.mission` を検証文言に一時変更（revision 76→77、同時更新の勝者で78）し、元の値に復元（revision 80）。担当者による no-op の部分保存（revision 79、業務内容の変化なし） |
| 業務内容の一致 | 検証後の `departments` と `mission` は検証前のベースラインと完全一致 |
| 付随する変化 | 保存のたびに `user_id`・`updated_by`・`updated_at` が直近の保存者に更新される（既存RPCの仕様）。業務データへの影響はなし |
| 財務 | 財務実績は変更なし（件数2のまま）。財務ガード・財務APIの拒否・競合は書込みなし |
| 未実施 | 画面経由の保存（全体保存・部分保存、STAGE2〜6）、保存失敗時の入力保持（画面）、旧タブ（画面）、AI承認付き保存、担当者によるKPI実績登録（OKR行あり/なし）、STAGE4財務編集、STAGE5実績登録、STAGE6借入編集、本番DBの復元試験 |
| 残存リスク | Data API は ON のまま。認証済み利用者は Vercel を経由せず REST・RPC で正規の書込みを行える（経営判断で受容）。完全な書込み凍結は未確認 |

### PHASE1 最終業務検証の再開

経営者による本番手動確認では、STAGE5財務実績、STAGE6借入条件、AI承認付き保存、担当者KPI実績の操作・保存が正常と報告された。個別レコードの独立照合・復元結果は未確認。エージェントによる残項目の本番DBへの書込み・復元および migration の追加適用は発生していない。保存経路と回帰テストの結果は [PHASE1実装報告書](docs/reports/POC_REMEDIATION_PHASE1_IMPLEMENTATION_20261207.md#最終判定と経営者による手動確認) に記録した。

## 2026-12-07 PHASE3 migration 適用（PR #52）

| 項目 | 内容 |
|---|---|
| 対象 | 企業作成（`provision_company`）と招待受諾（`accept_company_invite`）のRPC。両方とも SECURITY DEFINER、`service_role` のみ実行可 |
| 内容 | `provision_company` を置き換え（同じ引数・戻り値。トランザクション化と再試行の安全化）。`accept_company_invite` を新規作成。テーブルとデータの変更なし |
| 適用 SQL | [supabase/migrations/20261209000000_phase3_provision_invite_atomicity.sql](supabase/migrations/20261209000000_phase3_provision_invite_atomicity.sql)。`psql -1`（1トランザクション）で適用し、移行履歴の記録を同じトランザクションに入れた |
| 承認 | 経営者の承認（2026-12-07、AskUserQuestion で「承認する」） |
| 直前バックアップ | `prephase3-20261207-20261207-225546`（既存の backup-prod.ps1 Dump）。暗号化の往復検証・ハッシュ一致 True、エントリ 1039 |
| 適用前の読み取り確認 | `provision_company` は存在（service_role のみ実行可）。`accept_company_invite` は存在しない。直前の移行履歴は 20261208000000 |
| 適用後の読み取り確認 | 両関数とも SECURITY DEFINER、search_path 固定、`service_role` 実行可、`anon`・`authenticated`・`PUBLIC` は実行不可。移行履歴に 20261209000000 を記録。招待 57 件、企業 13 件、所属 17 件（件数は読み取りのみ） |
| 本番の動作確認（書込みなし） | 認証なしの企業登録 401、認証なしの招待受諾 401、不正な招待トークン 400、既存所属の企業登録は既存の企業IDを返す、存在しない招待IDは `invite_not_found`、既存所属のRPCは既存の企業IDを返す |
| 未実施 | 新規ユーザーによる企業作成の正常系、有効な招待の受諾の正常系（テスト用の新規アカウントと招待が必要なため）。PGlite の migration 試験 4 件で代替確認済み（本番の証跡ではない） |
| 切り戻し | [supabase/manual/20261209_phase3_rollback.sql](supabase/manual/20261209_phase3_rollback.sql)（適用前の本番定義から作成）。`accept_company_invite` を削除し、`provision_company` を戻す |
| デプロイ | PR #52（squash `de1c9255`）。Vercel Production は success、公開ページ HTTP 200 |

## 2026-12-07 PHASE4 反映（PR #53）・AI実施事項の登録簿修正（PR #54）

| 項目 | 内容 |
|---|---|
| DB 変更 | なし（migration の追加なし） |
| 反映 | PR #53（squash `6e682d6b`）。Vercel Production は success、公開ページ HTTP 200 |
| 修正 | PR #54（squash）: PHASE3 の取り込みで行がずれた AI 実施事項追加の根拠行（operations 登録簿）を合わせた |
| 検査 | 型検査 0 件（従来 59 件を解消）。全体 Jest は 659 スイート中 657 成功・2 失敗（5 テスト）。失敗は既存の `approvalSave.integrity`（4 件）と、PHASE2（#50）由来の `bankFinancialUnits`（1 件）。詳細は各報告書を参照 |

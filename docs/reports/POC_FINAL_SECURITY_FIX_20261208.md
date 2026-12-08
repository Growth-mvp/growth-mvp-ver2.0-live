# PoC 開始前の最終セキュリティ対応（R1〜R5・SECURITY DEFINER 関数）（2026-12-08）

PR #68 の最終リスク報告書（`POC_FINAL_SECURITY_RISK_REVIEW_20261208.md`）の指摘に対する対応。
本番 DB は**変更していない**。本番の読み取り（カタログと関数定義）と、リポジトリのコード確認のみ。
適用 SQL は `supabase/manual/20261208_final_security_hardening.sql` に用意したが、**未適用**。経営者の承認後に適用する。

## 1. 指摘ごとの結果

| # | 指摘 | 結果 | 状態 |
|---|---|---|---|
| R1 | 検証企業と顧客データの分離 | 運用ルールを `CLAUDE.md`（「検証対象と顧客データの分離」）に記録 | 完了 |
| R2 | Vercel の商用利用条件 | 契約変更は保留。顧客へのサービス提供前の残タスクとして管理 | 保留（残タスク） |
| R3 | 財務・借入保存の監査ログ | PoC 期間中の対応事項。今回は実装しない | 保留（PoC 期間中） |
| R4 | strategy_data の UPDATE ポリシー | 不正な直接更新は現在の権限で拒否されることを確認。追加の防御ポリシーの影響を確認し、適用 SQL を用意 | 承認待ち |
| R5 | anon・authenticated の過剰な表権限 | 6 表の TRUNCATE・REFERENCES・TRIGGER が不要であることを確認。REVOKE の SQL を用意 | 承認待ち |
| SD | authenticated が実行できる SECURITY DEFINER 関数（16 件） | 既確認 3 件に加え、未確認の 13 件を確認。重大な問題なし（任意の強化 1 件を提示） | 確認済み |

## 2. R4：strategy_data の UPDATE

### 確認（本番）
- `authenticated` は `strategy_data` に UPDATE 権限がない（表・列とも）。したがって、REST からの直接の UPDATE は**現在の権限で拒否される**。
- `strategy_data` の所有者は `postgres`、FORCE RLS は無効。
- 保存 RPC（`save_strategy_data_snapshot`、`save_strategy_departments_snapshot`、`stage4_use_draft`、`stage4_assign_project_identity`）は、いずれも所有者 `postgres` の SECURITY DEFINER。RLS の影響を受けない。
- クライアントコードに、`strategy_data` への直接の UPDATE はない（サーバー側は `admin`（サービスロール）で書き、ブラウザ側は RPC 経由。`backfillOkrs.ts` は `okrs` 表への書込み）。

### 対策（承認待ち）
- `strategy_data_update_role_guard`（RESTRICTIVE・UPDATE・authenticated）を追加。条件は admin・manager の所属。既存の PERMISSIVE な会員の UPDATE と AND で結合される。
- **影響**：
  - 直接の UPDATE は、現在の権限では元々拒否されるため、変化はない。
  - 保存 RPC は所有者（postgres）の権限で動くため、ポリシーの影響を受けない。
  - 一般社員の KPI 実績登録は `save_strategy_departments_snapshot` の RPC 経由のため、影響を受けない（member の制限は RPC 内で `member_strategy_patch_allowed` が行う）。
  - 将来、誤って UPDATE 権限が付与された場合に、一般社員の更新を防げる（防御の二重化）。

## 3. R5：過剰な表権限

### 確認（本番）
- TRUNCATE・REFERENCES・TRIGGER の権限が `anon` と `authenticated` に付与されているのは、次の 6 表のみ：
  `org_alignment_cases`、`org_alignment_insights`、`org_alignment_insight_sources`、`org_alignment_requests`、`org_alignment_shared_topics`、`org_alignment_stage_reflection_candidates`。
- PostgREST（REST API）は TRUNCATE を実行できない。REFERENCES・TRIGGER は、新しい外部キーやトリガーの作成にのみ使われる。
- アプリのコードに、これらの権限を使う箇所はない（`truncate` の一致はテキスト処理の関数名）。
- RLS は TRUNCATE に適用されないため、権限が残ると理論上はデータ消失の経路になる（DB 直接接続の権限がある場合）。

### 対策（承認待ち）
- 上記 6 表から、`anon`・`authenticated` の TRUNCATE・REFERENCES・TRIGGER を REVOKE。
- **影響**：アプリの機能に影響しない（使われていない権限）。`service_role` と `postgres` の権限は変わらない。

## 4. SECURITY DEFINER 関数（authenticated が実行できる 16 件）

既確認（既存の監査と本確認）：`delete_org_alignment_case`、`save_strategy_data_snapshot`、`stage4_use_draft`（認証・会社・役割を確認済み）。

今回確認した 13 件：

| 関数 | 種類 | 確認内容 | 判定 |
|---|---|---|---|
| `fn_company_role(c_id)` | 関数 | 呼出者本人の、その会社での役割のみを返す | 問題なし |
| `is_company_member(company, roles)` | 関数 | 呼出者本人の所属の有無のみを返す | 問題なし |
| `fn_same_company_user(target_user)` | 関数 | 呼出者と対象ユーザーが同じ会社にいるかの真偽値を返す | 低リスク（所属のオラクル。記録のみ） |
| `stage4_plan_documents_owner()` | 関数 | 表の所有者名のみを返す | 問題なし |
| `fn_is_company_admin(c_id)` | 関数 | admin の所属、**または会社の作成者**（`created_by`）を admin として扱う | 潜在的な経路（任意の強化・承認待ち。下記） |
| `save_strategy_departments_snapshot` | RPC | 認証、会社の所属、役割、戦略と会社の一致、revision。一般社員は `member_strategy_patch_allowed` で担当施策の実績に限定 | 問題なし |
| `stage4_assign_project_identity` | RPC | 認証、所属（admin・manager・member）、戦略と会社の一致、revision。未割当の施策の ID のみ割り当て | 低リスク（同じ会社の中の ID の整合性。担当の確認はない。記録のみ） |
| `generated_plans_guard` | トリガー | 識別子の不変、戦略と会社の一致 | 問題なし（PostgREST から呼べない） |
| `org_alignment_cases_anonymity_guard` | トリガー | 作成者は呼出者本人、匿名の場合は作成者を伏せる | 問題なし |
| `org_alignment_requests_requester_guard` | トリガー | 依頼者は呼出者本人 | 問題なし |
| `stage4_plan_documents_audit` | トリガー | 状態変更の履歴の記録 | 問題なし |
| `stage4_plan_documents_guard` | トリガー | 施策が戦略と会社に属すること、初期状態の検証 | 問題なし |
| `stage5_guard_finance_actual_entries` | トリガー | 認証済みの保存は、削除を admin・manager に限定。認証がない経路（サービスロール）は通す | 問題なし（設計どおり） |

### 任意の強化：`fn_is_company_admin` の作成者の条件（承認待ち）
- 作成者 10 件は、現在すべて admin。所属から外れた作成者は 0 件。
- しかし、作成者が**降格**された場合、この関数により admin と同じ扱いになり、次のポリシーで閲覧・編集が可能になる：`agent_logs`（管理者の閲覧）、`org_alignment_cases`（更新・削除）、`org_alignment_insights`、`org_alignment_insight_sources`、`org_alignment_request_messages`、`org_alignment_stage_reflection_candidates`、`org_alignment_shared_topics`（公開前の管理）。
- 対策：作成者の条件を外す（戻り値・引数・search_path は同じ）。
- **影響**：現在の 10 件の作成者はすべて admin のため、現時点では動作に変化はない。

### 切り戻し用の定義（適用前の本番定義）
```sql
CREATE OR REPLACE FUNCTION public.fn_is_company_admin(c_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  select exists ( select 1 from company_members m where m.company_id = c_id and m.user_id = auth.uid() and m.role = 'admin' )
  or exists ( select 1 from companies co where co.id = c_id and co.created_by = auth.uid() );
$function$;
```

### 補足（任意・将来）
- トリガー関数 6 件は、`anon` からも EXECUTE 権限を持つ。PostgREST から呼べないため、直接の悪用は想定しない。権限の最小化は将来の改善。

## 5. 適用 SQL（承認待ち）

`supabase/manual/20261208_final_security_hardening.sql`（`BEGIN`〜`COMMIT`）：
1. R5：6 表の TRUNCATE・REFERENCES・TRIGGER を、`anon`・`authenticated` から REVOKE。
2. R4：`strategy_data_update_role_guard`（RESTRICTIVE・UPDATE・authenticated）を作成。
3. 任意：`fn_is_company_admin` の作成者の条件を削除。

事後確認と切り戻しの SQL を同ファイルに記載。

### 適用前の推奨
- 適用は、影響の小さい時間帯に行う。適用後は、事後確認（権限が 0 件、ポリシーの存在、UPDATE 権限が false のまま、関数の定義）を読み取りで行う。
- 適用後、既存の検証企業で、一般社員の KPI 実績登録と、管理者の戦略保存が通ることを確認する（経営者の操作。検証企業に限定）。
- R4・R5 は、DB の変更である。経営者の承認が必要。

## 6. 残タスク（PoC 期間中・将来）

- R2：Vercel の商用利用条件（顧客へのサービス提供前に確認）。
- R3：財務・借入保存の監査ログ（PoC 期間中に実装）。
- 第 3 章の低リスク項目：`fn_same_company_user` の所属のオラクル、`stage4_assign_project_identity` の担当の確認（記録のみ）。
- 既知の残タスク（`SECURITY_AUDIT_A1_A4_20261208.md` 第 9 章）：GitHub 非公開化、依存 4 件、入力サイズ上限、分散環境のレート制限、CI、CSP、鍵の手順書。
- 未確認（合格とはしない）：全 API の会社範囲と役割の個別の再検証（既存の監査と本確認のサンプルに限る）。AI の出力が役割を超える情報を含まないことの確認。

以上。

# PoC 開始前の最終セキュリティ強化：本番適用と検証の結果（2026-12-08）

経営者の承認（R4・R5・`fn_is_company_admin` の 3 項目の適用）に基づき、適用・検証を行った。
適用 SQL：`supabase/manual/20261208_final_security_hardening.sql`（SHA-256 `d276b55e22c160c88c298850d073a67d8ff15b58bb08f1cc05d98a7a6b47f7ad`）。
切り戻し SQL：`supabase/manual/20261208_final_security_hardening_rollback.sql`。
顧客データの変更・削除はしていない。検証は、指定された検証企業（「PHASE52B2検証用（削除しない）」）と、その隔離コピーだけを対象とした。

## 1. 適用前の本番の状態（読み取り）

| 項目 | 値（MD5 など） |
|---|---|
| anon・authenticated の表権限（information_schema） | 144 件（md5 `31a85533…`） |
| public のポリシー | 96 件（md5 `bb6cb3c3…`） |
| `fn_is_company_admin` の定義（pg_get_functiondef） | md5 `bcdd6192…` |
| authenticated の strategy_data の UPDATE 権限 | なし（表・列とも） |
| anon・authenticated の TRUNCATE・REFERENCES・TRIGGER | 36 件（6 表 × 2 ロール × 3 権限） |

## 2. 切り戻し SQL の検証（隔離環境）

- 適用前バックアップ（`prefinalsec-20261208-20261208-113509`）を隔離環境に復元し、適用前の状態が本番と一致することを確認（上記の 5 つの値がすべて一致）。
- 適用 → 切り戻し → 再確認の順で、切り戻し後の値が適用前の本番と**完全に一致**することを確認。
- 途中で、切り戻し SQL の関数本文が適用前の定義と空白の差で一致しないことを発見し、適用前の定義の文字列どおりに修正（適用 SQL は変更していない）。修正後、関数定義のハッシュが一致。

## 3. 隔離環境での検証（適用後）

隔離環境（ローカルの PostgreSQL 17、loopback のみ、本番と接続なし）で、本番の適用前バックアップの復元コピーに適用し、次を確認した（すべてトランザクション内で実施し、最後にロールバック）。

| # | 検証 | 適用後 | 適用前（比較） | 判定 |
|---|---|---|---|---|
| T1 | 一般社員の戦略データの直接 UPDATE（テストのため権限を一時付与） | 0 行（RESTRICTIVE ポリシーで拒否） | 1 行（更新できる） | R4 の効果 |
| T2 | admin の直接 UPDATE（同上） | 1 行 | 1 行 | 正規の経路は維持 |
| T3 | admin の戦略保存（`save_strategy_data_snapshot`） | 成功 | 成功 | 正常な戦略保存は維持 |
| T4 | 一般社員の戦略全体の保存 | 拒否（役割） | 拒否（役割） | 変化なし |
| T5 | 一般社員の担当施策の KPI 実績保存（`save_strategy_departments_snapshot`、担当 pv-hub-2、履歴付き） | 成功 | 成功 | **一般社員の KPI 保存は維持** |
| T6 | 一般社員の担当外の施策の変更 | 拒否（担当の制限） | 拒否 | 変化なし |
| T7 | 組織変革ルームの案件の登録（一般社員） | 成功 | 成功 | 維持 |
| T8 | 組織変革ルームの案件の更新（admin） | 成功（0 行は既存データの条件による） | 成功（0 行） | 維持 |
| T9 | 作成者を一般社員に降格した後の `fn_is_company_admin` | false | true | 作成者の権限の制御 |
| T10 | authenticated の TRUNCATE（org_alignment_cases） | 拒否（権限なし） | 外部キーのため失敗（権限は付与されていた） | R5 の効果 |
| T11 | authenticated の既存 RPC の実行権限（8 件） | すべて true | すべて true | 既存 RPC の権限は維持 |
| T12 | anon の SELECT（org_alignment_cases） | true（行は RLS で制御） | true | 変化なし |

注：T1・T2 のテストでは、権限を一時的に付与してポリシーの効果だけを確かめた（ロールバックで取り消し）。T9 のテストでは、別の利用者を一時的に admin にしてから作成者を降格した（ロールバックで取り消し）。

## 4. 本番への適用

1. 経営者の承認を得た。
2. 適用前の本番の状態を読み取りで確認し、ベースラインと一致することを確認。
3. 既存の `backup-prod.ps1` で適用前バックアップを取得（`prefinalsec-20261208-20261208-113509`、往復検証 True、ロールダンプ True、TOC 1066 エントリ）。
4. 適用 SQL を、コミット済みファイルのハッシュ照合（`d276b55e…`）のうえ、`backup-prod.ps1 -Mode Apply` で適用。`BEGIN`〜`COMMIT` が成功（REVOKE 6、CREATE POLICY 1、CREATE FUNCTION 1）。

## 5. 事後確認（本番・読み取り専用）

| 項目 | 結果 |
|---|---|
| authenticated の strategy_data の UPDATE 権限 | false（直接更新は拒否） |
| `strategy_data_update_role_guard` | 存在（RESTRICTIVE・UPDATE） |
| anon・authenticated の TRUNCATE・REFERENCES・TRIGGER | 0 件（36 件を剥奪） |
| 組織変革の 6 表の authenticated の CRUD | 維持（剥奪は TRUNCATE・REFERENCES・TRIGGER のみ） |
| `fn_is_company_admin` の定義の作成者の条件 | 含まない |
| 既存 RPC 8 件の authenticated の実行権限 | すべて true |
| anon の org_alignment_cases の TRUNCATE | false |
| 権限の件数・ポリシーの件数 | 108 件（144 → 108）・97 件（96 → 97） |

## 6. 残存事項（本対応の範囲外）

- R3（財務・借入の保存の監査ログ）は、PoC 期間中の対応事項として残す。
- トリガー関数 6 件の anon への EXECUTE は残る（PostgREST から呼べないため、影響は限定的。権限の最小化は将来の改善）。
- `fn_same_company_user`（所属のオラクル）と `stage4_assign_project_identity`（担当の確認なし）は、低リスクとして記録のみ。
- 既知の残タスク（GitHub 非公開化、Vercel の商用条件、依存 4 件、入力サイズ上限、分散環境のレート制限、CI、CSP、鍵の手順書）は、`SECURITY_AUDIT_A1_A4_20261208.md` 第 9 章のとおり。

以上。

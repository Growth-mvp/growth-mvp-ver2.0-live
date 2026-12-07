# PHASE4 ID09 受入検証・復元証跡

更新日: 2026-12-07
ブランチ: `codex/phase4-audit-evidence-typecleanup-20261207`

## 対象と判定

本書は、既存の受入検証・DB復元関連記録の所在と検証範囲を明確にし、復元判断の会社スコープ保護について回帰テストを追加した記録である。既存のバックアップ環境を作り直したり、顧客DBから復元したりしていない。

| 対象 | 証跡 | 区分 | 結果 |
|---|---|---|---|
| DBの会社スコープ未確定時の復元判断 | `utils/persist/restoreWithAudit.test.ts` | Jest単体 | 合格。snapshot読込・clear・DB読込を行わない |
| 別会社snapshotの除外 | 同上 | Jest単体 | 合格。snapshotをclearし、DB復元先を誤って変更しない |
| DB最新値の優先とrevisionの受渡し | 同上 | Jest単体 | 合格。DBのstrategy ID/revisionをhydrated stateとdecisionに返す |
| 保存revision、競合、財務ガード、PostgRESTのロール別試験 | `docs/reports/POC_REMEDIATION_PHASE1_IMPLEMENTATION_20261207.md` | 既存の隔離PostgreSQL/PostgREST証跡 | 参照。再実行していない |
| STAGE4〜6の保存・復元調査 | `docs/investigation/stage4-stage5-save/stage5/RESTORE_NOT_READY_ROOT_CAUSE_INVESTIGATION.md` | 既存の調査記録 | 参照。今回の新規対象外 |

## テストの実行

既存依存関係を読み取り専用で利用して、次を実行する。

```sh
NODE_PATH=/workspace/work/repo/node_modules /workspace/work/repo/node_modules/.bin/jest \
  --runInBand --silent --noStackTrace --config jest.config.js \
  utils/persist/restoreWithAudit.test.ts
```

テストは復元先会社が未確定の場合、他社snapshotを見ないこと、会社IDが合う場合にDBのstrategy IDとrevisionを採用することを確認する。テストはDB接続・認証接続・実バックアップの復元を実行しない。

## 証跡の限界と復旧判断

- 既存の隔離PostgreSQL 15/PostgREST試験は、revision guardや権限制御、既存ガードとの組合せを確認した証跡として参照する。PostgreSQL試験をSupabase Authや本番DB復元の証明とは扱わない。
- 2026-12-07のPHASE1報告書は、DBバックアップからの実復元を「未実施」と記録している。本書でも合格に読み替えない。
- 本番復元の承認前に、運用者はSupabaseの既存バックアップから隔離先へ復元し、復元時刻、対象環境、schema/migration状態、行数・会社スコープ集計、代表的な非顧客識別子の整合、接続先の分離を記録すること。顧客本文を証跡に転載しない。
- 復元先の検証に合格するまで、復元データへアプリ利用者を接続しない。復元後にrevision付き保存と読み戻しを検証し、切替判断者・日時・結果を監査記録へ追記する。

## PHASE1報告との関連

既存の総合結果は [POC_REMEDIATION_PHASE1_IMPLEMENTATION_20261207.md](POC_REMEDIATION_PHASE1_IMPLEMENTATION_20261207.md) と [GROWTH_SHIFT_PHASE_1.md](GROWTH_SHIFT_PHASE_1.md) に記録されている。PHASE1の本番業務検証や復元試験が未実施と記された項目は、そのまま未確認として扱う。

## 本番反映（2026-12-07）

- PR #53 をマージし、Vercel Production の成功を確認（`6e682d6b`）。DB変更なし。
- 型検査は 0 件（従来 59 件）。全体 Jest は 659 スイート中 657 成功・2 失敗（5 テスト）。
  - `store/approvalSave.integrity.test.ts`（4件）: 修正前の main でも失敗する既存の失敗。
  - `lib/plans/bankFinancialUnits.test.ts`（1件）: PHASE2（#50、利息の年度別計算）の変更で、新規借入の初年度の元本が 0 になる。修正前（a21a0fa7）では成功。経営判断が必要な未解決事項。
- PHASE3 の取り込みで操作登録簿の行番号がずれた件は PR #54 で修正。
- 実バックアップからの復元試験は未実施（本番DBへの復元操作は行っていない）。

## 後続の解消（2026-12-07）

- 上記の2件の失敗（`bankFinancialUnits`、`approvalSave.integrity`）は、PR #56（squash `5e1c772c`）で解消した。PR #56 の head で関連46スイート（679件）が成功。
- 本番: Vercel Production の成功を確認（`5e1c772c`）。DB変更なし。

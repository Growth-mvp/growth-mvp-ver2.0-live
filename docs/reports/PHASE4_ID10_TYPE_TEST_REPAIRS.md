# PHASE4 ID10 型エラー・テスト修正

更新日: 2026-12-07
ブランチ: `codex/phase4-audit-evidence-typecleanup-20261207`

## 結果

過去の未変更main比較記録にはTypeScript 59件と、3スイート21件の失敗が記録されていた。今回の対象テスト3スイートは原因を修正し、失敗0件になった。型チェックは既存依存関係を使った全体実行でexit 0。ビルドはキャッシュ無効化とダミーSupabase環境値で成功した。

## 修正内容

- UIテストが古い会社名placeholderに依存していたため、会社候補入力へアクセシブルな名前を付け、role/nameで検索するように変更。財務セグメントの期待値も実際の精度に合わせた。
- 相談品質dry-runの条件Aにも本番と同じdeveloper口調メッセージを加えた。実際のAPI promptに存在しない評価用固定文を条件Aへ追加していた誤りを除去し、両条件の送信構造を揃えた。
- 登録データ不足時の営業利益率も他の4指標と同じ「データなし」を返すように統一した。
- 既存型定義と利用側の不一致を修正し、レポート抽出時の不正形式をstring型へ正規化した。財務入力のdisabled状態を入力・貼付・キーボード操作へ反映する。
- APIの状態値、Stage2ストーリー生成の配列/string型、PDF設定、財務効果テスト、CSVインポートテスト等の型不整合を修正した。

## 実行結果

| 確認 | 結果 |
|---|---|
| 対象3失敗スイート（payload-dryrun 7件、CompanyAutofillPanel 13件、agentPrompt 1件） | 含まれるテストを再実行し全成功 |
| ID09復元判断テスト | 成功 |
| 関連する財務効果・下書き保存テスト | 成功 |
| 対象Jest実行 | 7 suites passed, 67 tests passed |
| 全体TypeScript | exit 0（既存依存ディレクトリを読み取り専用利用） |
| Next.js production build | 成功、69静的ページ生成 |
| `git diff --check` | 成功 |

Next.js buildは当初、約412MBの空き容量でwebpack cache作成によりENOSPCになった。生成物は本worktreeの一時buildディレクトリのみ削除し、他worktreeのファイルは変更していない。webpack cacheを無効にしてbuildを再実行し成功した。ビルド時にNext.jsがtsconfigを自動整形するため、その変更は元の状態へ戻した。

Build warning: `@upstash/redis` がEdge Runtime非対応のNode.js API (`process.version`) を参照する警告が出た。今回の修正から生じたものではなく、ビルド完了は阻害しなかった。

## 実行コマンド

```sh
NODE_PATH=/workspace/work/repo/node_modules /workspace/work/repo/node_modules/.bin/jest \
  --runInBand --silent --noStackTrace --config jest.config.js \
  eval/quality/payload-dryrun.test.ts \
  lib/agentPrompt.stage1.test.ts \
  components/stage1/CompanyAutofillPanel.test.tsx \
  utils/persist/restoreWithAudit.test.ts \
  lib/autofill/financeWrite.test.ts \
  lib/stage2/finalStoryDraft.test.ts \
  eval/integration/phase25FinanceEffectProbe.test.ts
```

全体型チェックは`/tmp/phase4-tsconfig.json`から本worktreeのtsconfigを継承し、`/workspace/work/repo/node_modules`を解決先にした一時設定で実行した。リポジトリ内の依存関係、lockfile、他Phaseのworktreeは変更していない。

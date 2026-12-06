# AGENTS.md

エージェント（Claude Code 等）が本リポジトリで作業するときの規則。CLAUDE.md と合わせて守る。

## DB エラーコードのルール

- 業務上のバージョン競合、revision 不一致、状態不一致を通知する目的で、SQLSTATE 40001 や 40P01 を独自に発生させてはならない。
- PostgREST の再試行を誘発しない適切なエラーコードを使う。HTTP 409 を返す場合は PT409 を基本候補とする（PostgREST は PT + 3桁を HTTP ステータスに対応づける）。
- 真正なデータベースのトランザクション競合（PostgreSQL 自身が発生させる serialization_failure / deadlock）とは区別する。真正な競合を機械的に置換しない。
- 旧 rollback SQL（40001 を含むもの）は、PT409 の移行後に実行しない。実行が必要な場合は、エラーコードを読み替えてから石原の承認を得る。
- アプリ側は、移行前の 40001 と移行後の PT409 の両方を 409 の競合として扱う（移行の順序に依存しないため）。
- 関連：`supabase/migrations/20261206000000_pt409_business_conflict_codes.sql`、`DB_CHANGE_HISTORY.md`。

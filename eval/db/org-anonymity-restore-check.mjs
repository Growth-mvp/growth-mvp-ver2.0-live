/* 本番の読み取りバックアップ（prod-backup-readonly.mjs の出力）を、隔離DB（PGlite）へ復元して件数と主要な列を照合する。
 * 実行：node eval/db/org-anonymity-restore-check.mjs <バックアップのフォルダ>。本番には接続しない。 */
import fs from 'fs';
import path from 'path';
import { PGlite } from '@electric-sql/pglite';

const ROOT = process.cwd();
const dir = process.argv[2];
if (!dir) throw new Error('バックアップのフォルダを指定してください');
const schema = fs.readFileSync(path.join(ROOT, 'supabase/schema_remote_20260708.sql'), 'utf8');
const standin = fs.readFileSync(path.join(ROOT, 'eval/db/standin.sql'), 'utf8');
const grab = (re, label) => {
  const m = schema.match(re);
  if (!m) throw new Error(`定義が見つからない: ${label}`);
  return m[0];
};
const table = (name) => grab(new RegExp(String.raw`CREATE TABLE IF NOT EXISTS "public"\."${name}" \([\s\S]*?\r?\n\);`), name);
const constraints = (name) => [...schema.matchAll(new RegExp(`ALTER TABLE ONLY "public"\."${name}"\n\s+ADD CONSTRAINT[^;]+;`, 'g'))].map((m) => m[0]);

const db = new PGlite();
const results = [];
const check = (name, pass, detail = '') => results.push({ name, pass: !!pass, detail });
await db.exec(standin);
await db.exec('create schema if not exists auth; create table if not exists auth.users (id uuid primary key);');
await db.exec('alter table companies add column if not exists created_by uuid;');
const TABLES = ['org_alignment_cases', 'org_alignment_requests', 'org_alignment_insight_sources'];
for (const t of TABLES) await db.exec(table(t));
// 外部キー（参照先が無い行は、復元の順序で受けられる範囲だけ付ける）
for (const t of TABLES) {
  for (const c of constraints(t)) {
    if (/PRIMARY KEY|UNIQUE/.test(c)) await db.exec(c);
  }
}

const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
for (const t of TABLES) {
  const rows = JSON.parse(fs.readFileSync(path.join(dir, `${t}.json`), 'utf8'));
  if (rows.length > 0) {
    await db.query(`insert into ${t} select * from json_populate_recordset(null::${t}, $1::json)`, [JSON.stringify(rows)]);
  }
  const back = await db.query(`select count(*)::int as n from ${t}`);
  check(`${t}：件数が一致する`, back.rows[0].n === rows.length && rows.length === manifest.tables[t].rows, `元=${rows.length} 復元=${back.rows[0].n}`);
}

// 主要な列の一致（作成者・依頼者・公開範囲・状態・ID）
const casesOrig = JSON.parse(fs.readFileSync(path.join(dir, 'org_alignment_cases.json'), 'utf8'));
const casesBack = (await db.query('select id, created_by, visibility_mode, status, company_id from org_alignment_cases order by id')).rows;
const pick = (r) => ({ id: r.id, created_by: r.created_by ?? null, visibility_mode: r.visibility_mode, status: r.status, company_id: r.company_id });
const norm = (rows) => JSON.stringify(rows.map(pick).sort((a, b) => a.id.localeCompare(b.id)));
check('org_alignment_cases：ID・作成者・公開範囲・状態・会社が一致する', norm(casesOrig) === norm(casesBack), `元=${casesOrig.length} 復元=${casesBack.length}`);
const reqOrig = JSON.parse(fs.readFileSync(path.join(dir, 'org_alignment_requests.json'), 'utf8'));
const reqBack = (await db.query('select id, requested_by, case_id, status from org_alignment_requests order by id')).rows;
const reqNorm = (rows) => JSON.stringify(rows.map((r) => ({ id: r.id, requested_by: r.requested_by ?? null, case_id: r.case_id, status: r.status })).sort((a, b) => a.id.localeCompare(b.id)));
check('org_alignment_requests：ID・依頼者・ケース・状態が一致する', reqNorm(reqOrig) === reqNorm(reqBack), `元=${reqOrig.length} 復元=${reqBack.length}`);
check('バックアップの件数が、取得時の記録と一致する（改ざん・欠落がない）', TABLES.every((t) => manifest.tables[t].rows === JSON.parse(fs.readFileSync(path.join(dir, `${t}.json`), 'utf8')).length), '');

const pass = results.filter((r) => r.pass).length;
const lines = ['# 本番バックアップの隔離DBへの復元確認', '', `- バックアップ: ${dir}`, `- 結果: ${pass}/${results.length} 件が期待どおり`, '', ...results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? `（${r.detail}）` : ''}`), ''];
const outDir = path.join(ROOT, 'eval/db/results-org-anonymity');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'restore-check.md'), lines.join('\n'));
console.log(lines.join('\n'));
await db.close();
process.exit(pass === results.length ? 0 : 1);

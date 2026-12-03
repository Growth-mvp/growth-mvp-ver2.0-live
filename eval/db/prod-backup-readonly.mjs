/* 本番の読み取り専用のバックアップ（GET のみ）。対象の表の全行と、公開スキーマの定義（OpenAPI）を、リポジトリの外へ保存する。
 * 書き込みは行わない。値・キーは表示せず、件数と内容のハッシュだけを表示する。 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const env = Object.fromEntries(
  fs.readFileSync(path.join(process.cwd(), '.env.local'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => {
    const i = l.indexOf('=');
    return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')];
  }),
);
const BASE = env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = env.SUPABASE_SERVICE_ROLE_KEY;
const headers = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.join(os.homedir(), 'org-anon-backup', stamp);
fs.mkdirSync(outDir, { recursive: true });

const TABLES = ['org_alignment_cases', 'org_alignment_requests', 'org_alignment_insight_sources'];
const manifest = { takenAt: new Date().toISOString(), method: 'REST GET（読み取りのみ）', tables: {} };
for (const t of TABLES) {
  const res = await fetch(`${BASE}/rest/v1/${t}?select=*&order=id`, { headers: { ...headers, Range: '0-99999' } });
  if (!res.ok) throw new Error(`${t}: HTTP ${res.status}`);
  const rows = await res.json();
  const text = JSON.stringify(rows);
  fs.writeFileSync(path.join(outDir, `${t}.json`), text);
  manifest.tables[t] = { rows: rows.length, sha256: crypto.createHash('sha256').update(text).digest('hex') };
}

// 公開スキーマの定義（読み取り専用）：表・列の有無を確かめる
const spec = await (await fetch(`${BASE}/rest/v1/`, { headers })).json();
const defs = spec.definitions ?? {};
manifest.schema = {
  org_alignment_cases_columns: Object.keys(defs.org_alignment_cases?.properties ?? {}).sort(),
  org_alignment_requests_columns: Object.keys(defs.org_alignment_requests?.properties ?? {}).sort(),
  table_org_alignment_case_owners_present: 'org_alignment_case_owners' in defs,
  table_org_alignment_request_requesters_present: 'org_alignment_request_requesters' in defs,
};
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ outDir, tables: Object.fromEntries(Object.entries(manifest.tables).map(([k, v]) => [k, { rows: v.rows, sha256_prefix: v.sha256.slice(0, 12) }])), schema: { ...manifest.schema, org_alignment_cases_columns: manifest.schema.org_alignment_cases_columns.length, org_alignment_requests_columns: manifest.schema.org_alignment_requests_columns.length } }, null, 2));

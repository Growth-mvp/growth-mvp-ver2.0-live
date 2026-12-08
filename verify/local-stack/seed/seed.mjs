// ローカル検証環境（127.0.0.1 のみ）へ、架空の検証企業とアカウントを投入する。
// 本番の接続先は受け付けない。実行: node verify/local-stack/seed/seed.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(
  fs.readFileSync(path.join(here, '..', 'local.env'), 'utf8')
    .split(/\r?\n/).filter(Boolean)
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }),
);
const apiUrl = new URL(env.API_URL);
if (!['127.0.0.1', 'localhost'].includes(apiUrl.hostname)) throw new Error('接続先がローカルではないため中止');
if (!env.SERVICE_ROLE_KEY) throw new Error('local.env に SERVICE_ROLE_KEY がありません');

const COMPANY = '00000000-0000-4000-8000-00000000c0de';
const STRATEGY = '00000000-0000-4000-8000-0000000057a7';
const DEPT = {
  sales: '00000000-0000-4000-8000-0000000000d1',
  commercial: '00000000-0000-4000-8000-0000000000d2',
  chain: '00000000-0000-4000-8000-0000000000d3',
};
const PASSWORD = process.env.VERIFY_LOCAL_PASSWORD;
if (!PASSWORD) throw new Error('VERIFY_LOCAL_PASSWORD を設定してください（ローカル専用）');
const USERS = [
  { key: 'admin', email: 'verify-admin@verify.example.test', role: 'admin', dept: null },
  { key: 'manager', email: 'verify-manager@verify.example.test', role: 'manager', dept: DEPT.commercial },
  { key: 'member', email: 'verify-member@verify.example.test', role: 'member', dept: DEPT.sales },
];

const headers = { apikey: env.SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SERVICE_ROLE_KEY}`, 'content-type': 'application/json' };
const ids = {};
for (const u of USERS) {
  const res = await fetch(`${env.API_URL}/auth/v1/admin/users`, {
    method: 'POST', headers,
    body: JSON.stringify({ email: u.email, password: PASSWORD, email_confirm: true }),
  });
  const body = await res.json();
  if (!res.ok) {
    if (String(body?.msg ?? body?.message ?? '').toLowerCase().includes('already')) {
      const list = await (await fetch(`${env.API_URL}/auth/v1/admin/users?per_page=200`, { headers })).json();
      ids[u.key] = list.users.find((x) => x.email === u.email).id;
    } else throw new Error(`create user ${u.key}: ${res.status}`);
  } else ids[u.key] = body.id;
}

const okr = (id, label, target, actual) => ({ id, label, unit: '件', target, actual: { value: actual, asOf: '2026-11-30', recordedAt: '2026-11-30T18:00:00.000Z' } });
const departments = [
  { id: DEPT.sales, name: '営業部', mission: '新規顧客を増やす', strategy: '新規商談を増やす', projects: [
    { id: 'proj-sales-new', title: '新規商談の創出', ownerUserId: ids.member, reason: '新規顧客を増やす', okrsV2: [okr('kr-sales-deals', '商談数', 30, 12)] },
  ] },
  { id: DEPT.commercial, name: '商業その他施設事業部', mission: '施設の価値を高める', strategy: 'テナント構成を見直す', projects: [
    { id: 'proj-tenant', title: '商業施設のテナント誘致', ownerUserId: ids.manager, reason: '空床を減らす', okrsV2: [okr('kr-tenant-contracts', 'テナント契約数', 12, 7), okr('kr-commercial-deals', '商談数', 20, 9)] },
  ] },
  { id: DEPT.chain, name: 'チェーンストア事業', mission: '店舗の売上を伸ばす', strategy: '既存店の売上を伸ばす', projects: [
    { id: 'proj-chain', title: '外食チェーン 既存店売上改善', ownerUserId: null, reason: '既存店の客数を増やす', okrsV2: [okr('kr-chain-sales', '既存店売上', 110, 96), okr('kr-chain-deals', '商談数', 25, 14)] },
  ] },
];
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sql = [
  `insert into companies (id, name) values (${q(COMPANY)}, '検証用モック株式会社（架空）') on conflict (id) do nothing;`,
  ...USERS.map((u) => `insert into company_members (company_id, user_id, role, department_id) values (${q(COMPANY)}, ${q(ids[u.key])}, ${q(u.role)}, ${u.dept ? q(u.dept) : 'null'}) on conflict do nothing;`),
  `insert into strategy_data (id, company_id, user_id, updated_by, company_name, industry, mission, vision, departments, finance_summary) values (${q(STRATEGY)}, ${q(COMPANY)}, ${q(ids.admin)}, ${q(ids.admin)}, '検証用モック株式会社（架空）', '金属部品製造', '地域の生活を支える', '2030年に選ばれる会社になる', ${q(JSON.stringify(departments))}::jsonb, '{}'::jsonb) on conflict (id) do update set departments = excluded.departments;`,
  `insert into user_company_profiles (user_id, company_id, position_category, job_title, responsibilities, consulting_style) values (${q(ids.manager)}, ${q(COMPANY)}, 'project_owner', '商業その他施設事業部 プロジェクト責任者', '商業施設のテナント誘致の進捗と社長への報告', 'auto') on conflict (user_id, company_id) do nothing;`,
  `insert into user_company_profiles (user_id, company_id, position_category, job_title, responsibilities, consulting_style) values (${q(ids.member)}, ${q(COMPANY)}, 'field_staff', '営業担当', '新規商談の創出', 'auto') on conflict (user_id, company_id) do nothing;`,
].join('\n');

execFileSync('docker', ['exec', '-i', 'supabase_db_growth-local-stack', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], { input: sql, stdio: ['pipe', 'inherit', 'inherit'] });
fs.writeFileSync(path.join(here, '..', 'fixtures.json'), JSON.stringify({ company: COMPANY, strategy: STRATEGY, users: ids, departments: DEPT }, null, 2));
console.log('seeded: company, 3 accounts, strategy with same-name KPI in 3 projects');

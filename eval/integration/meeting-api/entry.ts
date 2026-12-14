/* STAGE5 議事録APIの権限の検証（評価専用）。実際の route.ts を、隔離DB（PGlite）の上で動かす。
 * 差し替えは、Supabase の管理クライアント（getSupabaseAdmin）と、認証・所属の確認（rbacGuard）だけ。外部には接続しない。 */
import { createTestEnv, IDS } from '../../db/testEnv';
import { readFileSync } from 'node:fs';
import { GET, POST } from '../../../app/api/stage5/project-meetings/route';

const ALICE = IDS.alice;
const MANAGER = IDS.manager;
const BOB = IDS.bob;
const COMPANY = IDS.companyA;
const STRATEGY = IDS.strategyA;

type Sql = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

class Q {
  private op: 'select' | 'insert' | 'update' = 'select';
  private cols = '*';
  private values: Record<string, unknown> | null = null;
  private filters: { kind: 'eq' | 'in' | 'contains'; col: string; val: unknown }[] = [];
  private orders: { col: string; asc: boolean }[] = [];
  private rangeSpec: [number, number] | null = null;
  private limitN: number | null = null;
  private returning: string | null = null;
  private mode: 'many' | 'single' | 'maybe' = 'many';

  constructor(private table: string, private sql: Sql) {}
  select(cols = '*') { if (this.op === 'select') this.cols = cols; else this.returning = cols; return this; }
  insert(values: Record<string, unknown>) { this.op = 'insert'; this.values = values; return this; }
  update(values: Record<string, unknown>) { this.op = 'update'; this.values = values; return this; }
  eq(col: string, val: unknown) { this.filters.push({ kind: 'eq', col, val }); return this; }
  in(col: string, val: unknown[]) { this.filters.push({ kind: 'in', col, val }); return this; }
  contains(col: string, val: unknown[]) { this.filters.push({ kind: 'contains', col, val }); return this; }
  match(obj: Record<string, unknown>) { for (const [c, v] of Object.entries(obj)) this.eq(c, v); return this; }
  order(col: string, opts: { ascending?: boolean } = {}) { this.orders.push({ col, asc: opts.ascending !== false }); return this; }
  limit(n: number) { this.limitN = n; return this; }
  range(from: number, to: number) { this.rangeSpec = [from, to]; return this; }
  single() { this.mode = 'single'; return this.run(); }
  maybeSingle() { this.mode = 'maybe'; return this.run(); }
  then<T1, T2>(res: (v: unknown) => T1, rej?: (e: unknown) => T2) { return this.run().then(res, rej); }

  private async run(): Promise<{ data: unknown; error: { code?: string; message: string } | null }> {
    const params: unknown[] = [];
    const bind = (v: unknown, cast = '') => { params.push(v); return `$${params.length}${cast}`; };
    const where = this.filters.map((f) => {
      if (f.kind === 'eq') return `${f.col} = ${bind(f.val)}`;
      if (f.kind === 'in') return `${f.col} = any(${bind(f.val, '::uuid[]')})`;
      return `${f.col} @> ${bind(f.val, '::uuid[]')}`;
    });
    const clause = where.length ? ` where ${where.join(' and ')}` : '';
    const order = this.orders.length ? ` order by ${this.orders.map((o) => `${o.col} ${o.asc ? 'asc' : 'desc'}`).join(', ')}` : '';
    try {
      if (this.op === 'select') {
        let tail = '';
        if (this.rangeSpec) tail = ` limit ${this.rangeSpec[1] - this.rangeSpec[0] + 1} offset ${this.rangeSpec[0]}`;
        else if (this.limitN !== null) tail = ` limit ${this.limitN}`;
        const rows = await this.sql(`select ${this.cols} from ${this.table}${clause}${order}${tail}`, params);
        return this.shape(rows);
      }
      const entries = Object.entries(this.values ?? {});
      const cols = entries.map(([c]) => c).join(', ');
      const vals = entries.map(([c, v]) => bind(v, c === 'minutes' ? '::jsonb' : ''));
      if (this.op === 'insert') {
        const rows = await this.sql(`insert into ${this.table} (${cols}) values (${vals.join(', ')}) returning ${this.returning ?? '*'}`, params);
        return this.shape(rows);
      }
      const sets = entries.map(([c, v], i) => `${c} = ${vals[i]}`);
      const rows = await this.sql(`update ${this.table} set ${sets.join(', ')}${clause} returning ${this.returning ?? '*'}`, params);
      return this.shape(rows);
    } catch (e) {
      const err = e as { code?: string; message?: string };
      return { data: null, error: { code: err.code, message: String(err.message ?? e) } };
    }
  }

  private shape(rows: Record<string, unknown>[]) {
    if (this.mode === 'single') return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: 'rows' } };
    if (this.mode === 'maybe') return { data: rows[0] ?? null, error: null };
    return { data: rows, error: null };
  }
}

function makeAdmin(sql: Sql) {
  return { sql, from: (table: string) => new Q(table, sql) };
}

const FIXED_NOTES = '検証用の会議メモ';
const MINUTES = { progress: '進捗（検証）', decisions: '決定（検証）', nextActions: '次の一手（検証）', helpRequest: '協力依頼（検証）' };
const results: { id: string; name: string; pass: boolean; detail: string }[] = [];
const check = (id: string, name: string, pass: boolean, detail = '') => results.push({ id, name, pass: !!pass, detail });
const call = async (method: 'GET' | 'POST', userId: string, query: Record<string, string> = {}, body?: unknown) => {
  const url = new URL('http://local/api/stage5/project-meetings');
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const req = new Request(url, {
    method,
    headers: { authorization: `Bearer test:${userId}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = method === 'GET' ? await GET(req) : await POST(req);
  return { status: res.status, body: await res.json() as Record<string, any> };
};

(async () => {
  const env = await createTestEnv();
  const sql: Sql = env.sql;
  (globalThis as any).__meetingAdmin = makeAdmin(sql);

  // 認証スキーマと、議事録の表（提案SQL）を隔離DBに適用する
  await sql(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  end $$`);
  await sql('create schema if not exists auth');
  await sql('create table if not exists auth.users (id uuid primary key)');
  for (const u of [ALICE, BOB, MANAGER]) await sql('insert into auth.users (id) values ($1) on conflict do nothing', [u]);
  const migration = readFileSync('supabase/migrations/20261214120000_stage5_project_meetings.sql', 'utf8');
  for (const stmt of migration.split(/;\s*\n/).map((s) => s.replace(/^\s*(BEGIN|COMMIT)\s*$/gm, '').trim()).filter(Boolean)) {
    await sql(stmt);
  }

  // 施策の担当は alice（実施事項の所属の部門を、そのまま使う）
  const depts = JSON.parse(JSON.stringify((await env.strategyRow(STRATEGY)).departments));
  let target: { deptId: string; projectId: string } | null = null;
  for (const d of depts) for (const p of d.projects ?? []) if (!target) { target = { deptId: d.id, projectId: p.id }; p.ownerUserId = ALICE; }
  if (!target) throw new Error('施策がありません');
  await env.setStrategyA(depts);
  const scope = { companyId: COMPANY, strategyId: STRATEGY, departmentId: target.deptId, projectId: target.projectId };
  const meetingId = '00000000-0000-4000-8000-0000000003e1';

  // 1) 作成者（alice）が、会議の下書きを保存する（メモ・議事録つき）
  const created = await call('POST', ALICE, {}, { ...scope, meetingId, expectedVersion: 0, meetingDate: '2026-12-14', participants: '', participantIds: [], notes: FIXED_NOTES, minutes: MINUTES, status: 'draft' });
  check('3-0', '作成者が下書きを保存できる（201）', created.status === 201, `status=${created.status}`);

  // 2) 同じ施策にアクセスできる別利用者（manager）は、下書きと元メモを取得できない
  const other = await call('GET', MANAGER, scope as unknown as Record<string, string>);
  const otherText = JSON.stringify(other.body);
  check('3-1', '別利用者（manager）は、下書きを一覧で取得できない', other.status === 200 && Array.isArray(other.body.drafts) && other.body.drafts.length === 0, `status=${other.status} drafts=${other.body.drafts?.length}`);
  check('3-2', '別利用者（manager）の応答に、元メモ（notes）が含まれない', !otherText.includes(FIXED_NOTES) && !otherText.includes('"notes"'));

  // 3) 別の会社の利用者（同じ施策にはアクセスできない）、所属のない利用者は取得できない
  const bobRes = await call('GET', BOB, scope as unknown as Record<string, string>);
  check('3-3', '施策の担当でない一般社員（bob）は、下書きを取得できない', bobRes.status === 200 && (bobRes.body.drafts ?? []).length === 0 && !JSON.stringify(bobRes.body).includes(FIXED_NOTES), `status=${bobRes.status}`);

  // 4) 作成者（alice）は、自分の下書きと元メモを取得できる
  const author = await call('GET', ALICE, scope as unknown as Record<string, string>);
  const own = (author.body.drafts ?? [])[0];
  check('3-4', '作成者は、自分の下書きと元メモを取得できる', author.status === 200 && own?.notes === FIXED_NOTES && own?.id === meetingId, `drafts=${author.body.drafts?.length}`);

  // 5) 作成者が確定する → 確定版に元メモが残らず、別利用者は確定版を見られる（参加者の範囲のみ）
  const published = await call('POST', ALICE, {}, { ...scope, meetingId, expectedVersion: 1, meetingDate: '2026-12-14', participants: '協力者（検証）', participantIds: [BOB], notes: FIXED_NOTES, minutes: MINUTES, status: 'published' });
  check('3-5', '確定に成功し、確定版の表に元メモ（notes）が残らない', published.status === 200 && (published.body.meeting?.notes ?? '') === '', `status=${published.status}`);
  const bobPublished = await call('GET', BOB, scope as unknown as Record<string, string>);
  const bobRows = bobPublished.body.published ?? [];
  const managerPublished = await call('GET', MANAGER, scope as unknown as Record<string, string>);
  check('3-6', '確定版は、参加者（bob）から閲覧でき、元メモは含まれない', bobPublished.status === 200 && bobRows.length === 1 && !JSON.stringify(bobPublished.body).includes(FIXED_NOTES));
  check('3-6b', '確定版は、参加者でも管理範囲でもない manager からは見えない', managerPublished.status === 200 && (managerPublished.body.published ?? []).length === 0);
  const authorAfter = await call('GET', ALICE, scope as unknown as Record<string, string>);
  check('3-7', '確定後は、作成者の下書き一覧から消えている', (authorAfter.body.drafts ?? []).length === 0);

  const pass = results.filter((r) => r.pass).length;
  const out = { total: results.length, pass, fail: results.length - pass, results, target: { ...target }, meetingId };
  console.log(JSON.stringify(out, null, 2));
  process.exit(pass === results.length ? 0 : 1);
})().catch((e) => {
  console.error('harness error', e);
  process.exit(2);
});

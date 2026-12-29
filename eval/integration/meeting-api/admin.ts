/* 隔離DB（PGlite）の上で、Supabase の問い合わせ（from/select/eq/…）を動かす簡易クライアント（評価専用）。 */
export type Sql = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

type Cond = { kind: 'eq' | 'neq' | 'gte' | 'lte' | 'gt' | 'lt' | 'in' | 'contains'; col: string; val: unknown };
type Result = { data: unknown; error: { code?: string; message: string } | null; count?: number | null };

class Q {
  private op: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private cols = '*';
  private head = false;
  private wantCount = false;
  private values: Record<string, unknown> | null = null;
  private filters: Cond[] = [];
  private orders: { col: string; asc: boolean }[] = [];
  private rangeSpec: [number, number] | null = null;
  private limitN: number | null = null;
  private returning: string | null = null;
  private mode: 'many' | 'single' | 'maybe' = 'many';

  constructor(private table: string, private sql: Sql) {}
  select(cols = '*', opts: { count?: string; head?: boolean } = {}) {
    if (this.op === 'select') { this.cols = cols; this.head = opts.head === true; this.wantCount = !!opts.count; }
    else this.returning = cols;
    return this;
  }
  insert(values: Record<string, unknown>) { this.op = 'insert'; this.values = values; return this; }
  update(values: Record<string, unknown>) { this.op = 'update'; this.values = values; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(col: string, val: unknown) { this.filters.push({ kind: 'eq', col, val }); return this; }
  neq(col: string, val: unknown) { this.filters.push({ kind: 'neq', col, val }); return this; }
  gte(col: string, val: unknown) { this.filters.push({ kind: 'gte', col, val }); return this; }
  lte(col: string, val: unknown) { this.filters.push({ kind: 'lte', col, val }); return this; }
  gt(col: string, val: unknown) { this.filters.push({ kind: 'gt', col, val }); return this; }
  lt(col: string, val: unknown) { this.filters.push({ kind: 'lt', col, val }); return this; }
  in(col: string, val: unknown[]) { this.filters.push({ kind: 'in', col, val }); return this; }
  contains(col: string, val: unknown[]) { this.filters.push({ kind: 'contains', col, val }); return this; }
  match(obj: Record<string, unknown>) { for (const [c, v] of Object.entries(obj)) this.eq(c, v); return this; }
  order(col: string, opts: { ascending?: boolean } = {}) { this.orders.push({ col, asc: opts.ascending !== false }); return this; }
  limit(n: number) { this.limitN = n; return this; }
  range(from: number, to: number) { this.rangeSpec = [from, to]; return this; }
  single() { this.mode = 'single'; return this.run(); }
  maybeSingle() { this.mode = 'maybe'; return this.run(); }
  then<T1, T2>(res: (v: unknown) => T1, rej?: (e: unknown) => T2) { return this.run().then(res, rej); }

  private opOf(c: Cond, bind: (v: unknown, cast?: string) => string): string {
    if (c.kind === 'in') return `${c.col} = any(${bind(c.val, '::uuid[]')})`;
    if (c.kind === 'contains') return `${c.col} @> ${bind(c.val, '::uuid[]')}`;
    const sym = { eq: '=', neq: '<>', gte: '>=', lte: '<=', gt: '>', lt: '<' }[c.kind];
    return `${c.col} ${sym} ${bind(c.val)}`;
  }

  private async run(): Promise<Result> {
    const params: unknown[] = [];
    const bind = (v: unknown, cast = '') => { params.push(v); return `$${params.length}${cast}`; };
    const where = this.filters.map((f) => this.opOf(f, bind));
    const clause = where.length ? ` where ${where.join(' and ')}` : '';
    const order = this.orders.length ? ` order by ${this.orders.map((o) => `${o.col} ${o.asc ? 'asc' : 'desc'}`).join(', ')}` : '';
    try {
      if (this.op === 'select') {
        if (this.head) {
          const rows = await this.sql(`select count(*)::int as n from ${this.table}${clause}`, params);
          return { data: null, error: null, count: Number(rows[0]?.n ?? 0) };
        }
        let tail = '';
        if (this.rangeSpec) tail = ` limit ${this.rangeSpec[1] - this.rangeSpec[0] + 1} offset ${this.rangeSpec[0]}`;
        else if (this.limitN !== null) tail = ` limit ${this.limitN}`;
        const rows = await this.sql(`select ${this.cols} from ${this.table}${clause}${order}${tail}`, params);
        return { ...this.shape(rows), count: this.wantCount ? rows.length : null };
      }
      if (this.op === 'delete') {
        const rows = await this.sql(`delete from ${this.table}${clause} returning ${this.returning ?? '*'}`, params);
        return this.shape(rows);
      }
      const entries = Object.entries(this.values ?? {});
      const cols = entries.map(([c]) => c).join(', ');
      const vals = entries.map(([c, v]) => bind(v, c === 'minutes' ? '::jsonb' : ''));
      if (this.op === 'insert') {
        const rows = await this.sql(`insert into ${this.table} (${cols}) values (${vals.join(', ')}) returning ${this.returning ?? '*'}`, params);
        return this.shape(rows);
      }
      const sets = entries.map(([c], i) => `${c} = ${vals[i]}`);
      const rows = await this.sql(`update ${this.table} set ${sets.join(', ')}${clause} returning ${this.returning ?? '*'}`, params);
      return this.shape(rows);
    } catch (e) {
      const err = e as { code?: string; message?: string };
      return { data: null, error: { code: err.code, message: String(err.message ?? e) } };
    }
  }

  private shape(raw: Record<string, unknown>[]): Result {
    const rows = raw.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => {
      if (!(value instanceof Date)) return [key, value];
      const iso = value.toISOString();
      return [key, key === 'meeting_date' ? iso.slice(0, 10) : iso];
    })));
    if (this.mode === 'single') return rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: 'rows' } };
    if (this.mode === 'maybe') return { data: rows[0] ?? null, error: null };
    return { data: rows, error: null };
  }
}

export function makeAdmin(sql: Sql) {
  return {
    sql,
    from: (table: string) => new Q(table, sql),
    auth: {
      admin: {
        async getUserById(id: string) {
          const [user] = await sql('SELECT id FROM auth.users WHERE id = $1', [id]);
          return { data: { user: user ? { id, user_metadata: { name: `検証ユーザー ${id.slice(-4)}` } } : null }, error: null };
        },
      },
    },
  };
}

/* ブラウザからの問い合わせ（メソッドの列）を、同じ簡易クライアントで再現する */
export async function runSteps(admin: ReturnType<typeof makeAdmin>, body: { table: string; steps: { m: string; a: unknown[] }[]; end: 'many' | 'single' | 'maybe' }): Promise<Result> {
  let q: any = admin.from(body.table);
  for (const step of body.steps) q = q[step.m](...step.a);
  if (body.end === 'single') return q.single();
  if (body.end === 'maybe') return q.maybeSingle();
  return q.then((v: Result) => v);
}

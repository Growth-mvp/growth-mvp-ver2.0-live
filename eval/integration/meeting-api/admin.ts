/* 隔離DB（PGlite）の上で、Supabase の問い合わせ（from/select/eq/…）を動かす簡易クライアント（評価専用）。 */
export type Sql = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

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

export function makeAdmin(sql: Sql) {
  return { sql, from: (table: string) => new Q(table, sql) };
}


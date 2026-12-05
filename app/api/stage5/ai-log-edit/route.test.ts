jest.mock('server-only', () => ({}));
const mockAccess = jest.fn();
const mockFrom = jest.fn();
const mockAudit = jest.fn();
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => ({ from: mockFrom }) }));
jest.mock('@/lib/server/stage3Adjustment', () => ({ loadStrategyAccess: (...a: unknown[]) => mockAccess(...a) }));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: (...a: unknown[]) => mockAudit(...a) }));
import { POST, PATCH } from './route';
const ids = { companyId: '00000000-0000-4000-8000-000000000001', strategyId: '00000000-0000-4000-8000-000000000002', logId: '00000000-0000-4000-8000-000000000003' };
const req = (body: object) => new Request('http://localhost/api/stage5/ai-log-edit', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
let record: Record<string, unknown>;
let conflict: boolean;
let failed: boolean;
let wrongStrategy: boolean;
let writes: number;
beforeEach(() => {
  jest.clearAllMocks(); conflict = false; failed = false; wrongStrategy = false; writes = 0;
  record = { id: ids.logId, company_id: ids.companyId, user_id: 'u1', okr_id: 'okr1', content: '__META__{"x":1}\n旧本文' };
  mockAccess.mockResolvedValue({ ok: true, access: { userId: 'u1', role: 'member' } });
  mockFrom.mockImplementation((table: string) => {
    let patch: Record<string, unknown> | undefined;
    const filters: Record<string, unknown> = {};
    const q: any = { select: () => q, eq: (key: string, value: unknown) => { filters[key] = value; return q; }, update: (v: Record<string, unknown>) => { patch = v; return q; }, maybeSingle: async () => {
      if (table === 'okrs') return { data: wrongStrategy ? null : { id: 'okr1' }, error: null };
      if (patch) { writes++; if (failed) return { data: null, error: { message: 'offline' } }; if (conflict || Object.entries(filters).some(([k,v]) => record[k] !== v)) return { data: null, error: null }; record = { ...record, ...patch }; }
      return { data: record, error: null };
    } };
    return q;
  });
});
it('承認前は保存せず、承認後は本文だけを変更しmetadataを保つ', async () => {
  const preview = await (await POST(req({ ...ids, text: '新本文' }))).json();
  expect(writes).toBe(0); expect(preview.beforeText).toBe('旧本文');
  expect((await PATCH(req({ ...ids, text: '新本文', before: preview.before }))).status).toBe(200);
  expect(record.content).toBe('__META__{"x":1}\n新本文');
  expect(mockAudit).toHaveBeenCalled();
});
it('本人以外・別戦略・一般社員の管理者フィードバック編集を拒否', async () => {
  record.user_id = 'other'; expect((await POST(req({ ...ids, text: '新' }))).status).toBe(403);
  record.user_id = 'u1'; wrongStrategy = true; expect((await POST(req({ ...ids, text: '新' }))).status).toBe(403);
  wrongStrategy = false; record.content = '[FB]\n旧'; expect((await POST(req({ ...ids, text: '新' }))).status).toBe(403);
  expect(writes).toBe(0);
});
it('管理者も自身のフィードバックのみ編集でき、種別を保つ', async () => {
  mockAccess.mockResolvedValue({ ok: true, access: { userId: 'u1', role: 'admin' } }); record.content = '[FB]\n旧';
  expect((await PATCH(req({ ...ids, text: '支援内容', before: record.content }))).status).toBe(200);
  expect(record.content).toBe('[FB]\n支援内容');
});
it('変更前値違い・並行更新・保存エラーを成功にしない', async () => {
  expect((await PATCH(req({ ...ids, text: '新', before: '違う' }))).status).toBe(409);
  conflict = true; expect((await PATCH(req({ ...ids, text: '新', before: record.content }))).status).toBe(409);
  conflict = false; failed = true; expect((await PATCH(req({ ...ids, text: '新', before: record.content }))).status).toBe(500);
});

import type { PGlite } from '@electric-sql/pglite';
import { extractConsultOperation } from '@/lib/aiOperations/consultOperation';
import { buildStage2OperationBlock, matchesStage2Request, stage2ExtraParser, stage2RequestArea, type Stage2InputContext } from '@/lib/stage2/stage2Input';
import { isSavedStage2Op, planStage2Input, type Stage2InputPreview } from '@/lib/stage2/stage2InputChange';
import { POST } from './route';
import { STAGE2_QUESTIONS_12 } from '@/lib/stage2/questions12';

function twelveAnswerSlots() {
  return STAGE2_QUESTIONS_12.map((q) => (q.id === 'ch0-q1'
    ? { id: q.id, answer: '既存の回答', deepDive: { question: '補助質問', sourceAnswerSnapshot: '既存の回答' } }
    : { id: q.id, answer: '' }));
}

const COMPANY = '10000000-0000-4000-8000-000000000001';
const STRATEGY = '20000000-0000-4000-8000-000000000001';
const ACTOR = '30000000-0000-4000-8000-000000000001';
const OTHER_COMPANY = '10000000-0000-4000-8000-000000000002';
const approval = { target: 'SWOTの強み', before: '既存の技術', after: '既存の技術\n保守の速さ' };

const mockAudit = jest.fn();
const mockBeforeUpdate = jest.fn<Promise<void>, []>();
const mockUpdate = jest.fn();
let db: PGlite;

jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: (...args: unknown[]) => mockAudit(...args) }));
jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => ({
  auth: { getUser: (token: string) => ({ data: { user: token === 'isolated' ? { id: ACTOR } : null } }) },
  from: (table: 'strategy_data' | 'company_members') => selectOrUpdate(table),
}) }));

// PostgREST と同じ SELECT / 条件付き UPDATE を、テスト専用の PostgreSQL で実行する。
function selectOrUpdate(table: 'strategy_data' | 'company_members') {
  let fields = '';
  let patch: Record<string, unknown> | undefined;
  const conditions: Record<string, unknown> = {};
  const jsonFields = new Set(['swot_suggestions', 'company_targets', 'answers12']);
  const query = {
    select(value: string) { fields = value; return query; },
    eq(key: string, value: unknown) { conditions[key] = value; return query; },
    limit() { return query; },
    update(value: Record<string, unknown>) { patch = value; mockUpdate(value); return query; },
    async maybeSingle() {
      const args = Object.values(conditions);
      const where = Object.keys(conditions).map((key, index) => `${key} = $${index + 1}`).join(' AND ');
      try {
        if (!patch) {
          const { rows } = await db.query(`SELECT ${fields} FROM ${table} WHERE ${where}`, args);
          return { data: rows[0] };
        }
        await mockBeforeUpdate();
        const setters = Object.keys(patch).map((key) => {
          args.push(jsonFields.has(key) ? JSON.stringify(patch![key]) : patch![key]);
          return `${key} = $${args.length}`;
        });
        const { rows } = await db.query(`UPDATE ${table} SET ${setters.join(', ')} WHERE ${where} RETURNING ${fields}`, args);
        return { data: rows[0] };
      } catch (error) { return { error }; }
    },
  };
  return query;
}

function request(overrides: Record<string, unknown> = {}, authenticated = true) {
  return new Request('http://localhost/api/ai-operations/stage2', {
    method: 'POST',
    headers: authenticated ? { Authorization: 'Bearer isolated', 'Content-Type': 'application/json' } : {},
    body: JSON.stringify({
      companyId: COMPANY, strategyId: STRATEGY, revision: 4,
      op: { kind: 'swot.add', field: 'strength', text: '保守の速さ' }, preview: approval, ...overrides,
    }),
  });
}

async function reread() {
  const { rows } = await db.query<Record<string, unknown>>('SELECT * FROM strategy_data WHERE id = $1', [STRATEGY]);
  return rows[0];
}

// PGlite（テスト専用のインメモリDB、本番DBには接続しない）を使う。実行：DB_MIGRATION_TEST=1 node --experimental-vm-modules node_modules/jest/bin/jest.js app/api/ai-operations/stage2/route.test.ts
const describeDb = process.env.DB_MIGRATION_TEST === '1' ? describe : describe.skip;

describeDb('STAGE2承認APIと隔離データベース', () => {
  beforeAll(async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    await db.exec(`
      CREATE TABLE company_members (company_id uuid, user_id uuid, role text, department_id uuid);
      CREATE TABLE strategy_data (
        id uuid PRIMARY KEY, company_id uuid NOT NULL, revision integer NOT NULL, updated_by uuid,
        strength text, weakness text, opportunity text, threat text,
        swot_suggestions jsonb, company_targets jsonb, answers12 jsonb, departments jsonb
      );
      CREATE FUNCTION bump_strategy_data_revision() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.revision := COALESCE(OLD.revision, 0) + 1; RETURN NEW; END $$;
      CREATE TRIGGER revision_trigger BEFORE UPDATE ON strategy_data
        FOR EACH ROW EXECUTE FUNCTION bump_strategy_data_revision();
    `);
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    mockBeforeUpdate.mockResolvedValue(undefined);
    await db.exec('TRUNCATE strategy_data, company_members');
    await db.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'admin')", [COMPANY, ACTOR]);
    await db.query(`INSERT INTO strategy_data
      (id, company_id, revision, strength, opportunity, swot_suggestions, company_targets, answers12, departments)
      VALUES ($1, $2, 4, '既存の技術', '成長市場', '{"midtermStrategy":{"goal":"優先施策"}}', $3, $4, '[{"name":"開発"}]')`,
    [STRATEGY, COMPANY,
      JSON.stringify([{ id: 'profit', label: '営業利益', base: 50, unit: '万円', dueYear: 2030, linkedIssueIds: ['issue1'] }]),
      JSON.stringify(twelveAnswerSlots()),
    ]);
  });

  afterAll(async () => { await db.close(); });

  it('管理者の承認でSWOTだけ保存し、再読み出しの値を画面に返す', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ revision: 5, patch: { strength: approval.after }, flash: 'stage2.swot.strength' });
    expect(await reread()).toMatchObject({ strength: approval.after, revision: 5, updated_by: ACTOR, departments: [{ name: '開発' }] });
    expect(mockUpdate.mock.calls[0][0]).toEqual({ strength: approval.after, revision: 5, updated_by: ACTOR });
    expect(mockAudit).toHaveBeenCalledTimes(1);
  });

  it.each(['manager', 'member'])('%s は承認画面を経由せず API に送っても書き込めない', async (role) => {
    await db.query('UPDATE company_members SET role = $1 WHERE user_id = $2', [role, ACTOR]);
    expect((await POST(request())).status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect((await reread()).revision).toBe(4);
  });

  it('未認証、別会社、別戦略を拒否する', async () => {
    expect((await POST(request({}, false))).status).toBe(401);
    expect((await POST(request({ companyId: OTHER_COMPANY }))).status).toBe(403);
    expect((await POST(request({ strategyId: OTHER_COMPANY }))).status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('提示した変更前の値が違えば保存しない', async () => {
    expect((await POST(request({ preview: { ...approval, before: '別の内容' } }))).status).toBe(409);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('承認後に並行更新が起きても、その版に上書きしない', async () => {
    mockBeforeUpdate.mockImplementationOnce(async () => { await db.exec("UPDATE strategy_data SET strength = '他の編集'"); });
    expect((await POST(request())).status).toBe(409);
    expect(await reread()).toMatchObject({ strength: '他の編集', revision: 5 });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('DBの保存失敗をエラーとして返す', async () => {
    await db.exec("ALTER TABLE strategy_data ADD CONSTRAINT validation_failure CHECK (strength <> E'既存の技術\\n保守の速さ')");
    try {
      expect((await POST(request())).status).toBe(500);
      expect(await reread()).toMatchObject({ strength: '既存の技術', revision: 4 });
      expect(mockAudit).not.toHaveBeenCalled();
    } finally {
      await db.exec('ALTER TABLE strategy_data DROP CONSTRAINT validation_failure');
    }
  });

  it('目標の値と年度は対象IDだけを更新し、ひも付けを保持する', async () => {
    const first = await POST(request({
      op: { kind: 'target.setBase', id: 'profit', label: '営業利益', unit: '万円', base: 90 },
      preview: { target: '業績目標「営業利益」', before: '50万円（2030年度）', after: '90万円（2030年度）' },
    }));
    expect(first.status).toBe(200);
    const second = await POST(request({
      revision: 5, op: { kind: 'target.update', id: 'profit', label: '営業利益', dueYear: 2032 },
      preview: { target: '業績目標「営業利益」', before: '90万円（2030年度）', after: '90万円（2032年度）' },
    }));
    expect(second.status).toBe(200);
    expect(await reread()).toMatchObject({ company_targets: [{ id: 'profit', base: 90, dueYear: 2032, linkedIssueIds: ['issue1'] }] });
  });

  it('既存の回答のない問いにも、12の枠のまま保存でき、他の回答と深掘りを保持する', async () => {
    const preview: Stage2InputPreview = {
      target: '12の問い（ch0-q2） その危機を放置した場合、今後、自社が失うものは何でしょうか？',
      before: '', after: '顧客の信頼',
    };
    expect((await POST(request({ op: { kind: 'answer.set', questionId: 'ch0-q2', text: preview.after }, preview }))).status).toBe(200);
    const answers = (await reread()).answers12 as Array<{ id: string; answer?: string }>;
    expect(answers).toHaveLength(12);
    expect(answers[0]).toMatchObject({ id: 'ch0-q1', answer: '既存の回答', deepDive: { question: '補助質問' } });
    expect(answers[1]).toMatchObject({ id: 'ch0-q2', answer: '顧客の信頼' });
  });

  it('機会を削除してもSWOTの候補に保存済みの中計は保持する', async () => {
    const response = await POST(request({
      op: { kind: 'swot.remove', field: 'opportunity', text: '成長市場' },
      preview: { target: 'SWOTの機会', before: '成長市場', after: '' },
    }));
    expect(response.status).toBe(200);
    expect(await reread()).toMatchObject({ opportunity: '', swot_suggestions: { midtermStrategy: { goal: '優先施策' } } });
  });

  const modelUrl = process.env.STAGE2_LOCAL_MODEL_URL;
  const liveTest = modelUrl && /^http:\/\/127\.0\.0\.1:\d+$/.test(modelUrl) ? it : it.skip;

  liveTest('実モデルの候補を承認して保存し、相談と曖昧な依頼では保存を開始しない', async () => {
    const ctx: Stage2InputContext = {
      swot: { strength: '既存の技術', weakness: '', opportunity: '', threat: '' },
      targets: [], answers: {}, focusQuestionId: null, questionIds: ['ch0-q1', 'ch0-q2'],
    };
    async function modelCandidate(user: string, history: Array<{ role: string; content: string }> = []) {
      const result = await fetch(`${modelUrl}/v1/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'qwen3-4b-instruct', temperature: 0, max_tokens: 300,
          messages: [
            { role: 'system', content: buildStage2OperationBlock(ctx, stage2RequestArea(user)) },
            ...history, { role: 'user', content: user },
          ],
        }),
      });
      expect(result.ok).toBe(true);
      const raw = (await result.json()).choices[0].message.content as string;
      const resultMarks = extractConsultOperation(raw, stage2ExtraParser(ctx));
      const op = resultMarks.extra ?? resultMarks.proposal;
      if (!op || typeof op !== 'object' || !('kind' in op) || op.kind === 'stage1.issue') return { raw, op: null };
      const stage2 = op as Parameters<typeof matchesStage2Request>[1];
      return { raw, op: isSavedStage2Op(stage2) && matchesStage2Request(user, stage2, ctx) ? stage2 : null };
    }

    const explicit = await modelCandidate('先ほど挙げた内容をSWOTの強みに登録して', [
      { role: 'user', content: '当社は保守対応が速いです。' },
      { role: 'assistant', content: '保守の速さは他社との差別化につながります。' },
    ]);
    expect(explicit).toMatchObject({ op: { kind: 'swot.add', field: 'strength' } });
    if (!explicit.op) throw new Error(explicit.raw);
    expect((await reread()).revision).toBe(4);
    const change = planStage2Input(explicit.op, ctx.swot);
    if (!change.ok) throw new Error(change.message);
    expect((await POST(request({ op: explicit.op, preview: change.preview }))).status).toBe(200);
    expect(await reread()).toMatchObject({ revision: 5, strength: change.preview.after });

    for (const user of ['保守の速さはSWOTの強みに入れるべきでしょうか？', 'この内容を12の問いの回答に登録して']) {
      const answer = await modelCandidate(user);
      expect(answer.op).toBeNull();
      expect(answer.raw.length).toBeGreaterThan(0);
    }
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  }, 300_000);
});

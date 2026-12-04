import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const schema = readFileSync(new URL('../../supabase/schema_remote_20260708.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../../supabase/migrations/20261204000100_org_alignment_topic_publication.sql', import.meta.url), 'utf8');
const sharedTopicTable = schema.match(/CREATE TABLE IF NOT EXISTS "public"\."org_alignment_shared_topics" \([\s\S]*?\n\);/u)[0];
const legacyPolicies = [...schema.matchAll(/CREATE POLICY "(?:Admins can manage|Members can read published) shared topics"[\s\S]*?;/gu)];
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [company, otherCompany, admin, member, outsider, resolved, unresolved] = [1, 2, 3, 4, 5, 6, 7].map(id);
const db = new PGlite();
let checks = 0;

function verify(actual, expected) {
  assert.deepEqual(actual, expected);
  checks++;
}

async function rejects(operation, code) {
  await assert.rejects(operation, (error) => error.code === code);
  checks++;
}

async function asRole(role, userId, sql, parameters = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`SET LOCAL ROLE ${role}`);
    await tx.query("SELECT set_config('app.test_user', $1, true)", [userId]);
    return (await tx.query(sql, parameters)).rows;
  });
}

try {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
      SELECT nullif(current_setting('app.test_user', true), '')::uuid
    $$;
    CREATE TABLE public.companies (id uuid PRIMARY KEY);
    CREATE TABLE public.company_members (company_id uuid, user_id uuid, role text);
    CREATE TABLE public.org_alignment_requests (id uuid PRIMARY KEY, company_id uuid, status text);
    CREATE FUNCTION public.fn_is_company_admin(p_company uuid) RETURNS boolean LANGUAGE sql AS $$
      SELECT EXISTS (SELECT 1 FROM public.company_members
        WHERE company_id = p_company AND user_id = auth.uid() AND role = 'admin')
    $$;
    ${sharedTopicTable}
    ALTER TABLE public.org_alignment_shared_topics ADD PRIMARY KEY (id);
    ALTER TABLE public.org_alignment_shared_topics ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON public.company_members TO authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.org_alignment_shared_topics TO authenticated;
    ${legacyPolicies.map(([sql]) => sql).join('\n')}
  `);
  await db.query('INSERT INTO public.companies VALUES ($1), ($2)', [company, otherCompany]);
  await db.query(`INSERT INTO public.company_members VALUES ($1, $2, 'admin'), ($1, $3, 'member'), ($4, $5, 'admin')`,
    [company, admin, member, otherCompany, outsider]);
  await db.query(`INSERT INTO public.org_alignment_requests VALUES ($1, $3, 'resolved'), ($2, $3, 'open')`,
    [resolved, unresolved, company]);
  await db.query(`INSERT INTO public.org_alignment_shared_topics (company_id, title, status) VALUES
    ($1, '既存の公開論点', 'published'), ($1, '既存の非公開論点', 'hidden')`, [company]);
  await db.exec(migration);

  const create = 'SELECT public.org_alignment_create_topic_draft($1, $2, $3) AS id';
  const getFor = (userId) => asRole('authenticated', userId,
    'SELECT title, publication_state FROM public.org_alignment_shared_topics ORDER BY title');
  verify(await getFor(member), [{ title: '既存の公開論点', publication_state: null }]);
  await rejects(asRole('authenticated', admin, create, [company, admin, resolved]), '42501');
  await rejects(asRole('service_role', admin, create, [company, member, resolved]), '42501');
  await rejects(asRole('service_role', admin, create, [company, admin, unresolved]), 'P0002');
  await rejects(asRole('service_role', outsider, create, [otherCompany, outsider, resolved]), 'P0002');
  const first = await asRole('service_role', admin, create, [company, admin, resolved]);
  const topicId = first[0].id;
  verify(await asRole('service_role', admin, create, [company, admin, resolved]), first);
  verify((await getFor(member)).length, 1);
  await rejects(asRole('authenticated', admin, 'SELECT * FROM public.org_alignment_topic_drafts'), '42501');
  verify(await asRole('authenticated', admin, `UPDATE public.org_alignment_shared_topics SET visibility = 'company',
    publication_state = 'published' WHERE id = $1 RETURNING id`, [topicId]), []);

  const firstVersion = { title: '全社論点', summary: '論点の説明', companyAxis: '判断基準', decision: '決まった対応',
    actionTitle: '担当を決める', actionOwner: '業務チーム', actionDueDate: '2027-01-20' };
  const save = (revision, action, content = null) => asRole('service_role', admin,
    'SELECT public.org_alignment_save_topic_draft($1, $2, $3, $4, $5, $6) AS revision',
    [company, admin, topicId, revision, action, content]);
  const published = (userId) => asRole('authenticated', userId,
    'SELECT title, alignment_result, next_actions FROM public.org_alignment_shared_topics WHERE id = $1', [topicId]);
  verify(await save(0, 'save', firstVersion), [{ revision: 1 }]);
  verify(await published(member), []);
  verify(await save(1, 'publish', firstVersion), [{ revision: 2 }]);
  verify(await published(member), [{ title: firstVersion.title, alignment_result: firstVersion.decision,
    next_actions: [{ title: firstVersion.actionTitle, owner: firstVersion.actionOwner, dueDate: firstVersion.actionDueDate, status: '未着手' }] }]);
  verify(await published(outsider), []);
  const revision = { ...firstVersion, decision: '更新した対応' };
  verify(await save(2, 'save', revision), [{ revision: 3 }]);
  verify((await published(member))[0].alignment_result, firstVersion.decision);
  await rejects(save(2, 'publish', revision), '40001');
  verify(await save(3, 'publish', revision), [{ revision: 4 }]);
  verify((await published(member))[0].alignment_result, revision.decision);
  verify(await save(4, 'hide'), [{ revision: 5 }]);
  verify(await published(member), []);
  await db.query('DELETE FROM public.org_alignment_requests WHERE id = $1', [resolved]);
  await rejects(save(5, 'publish', revision), '40001');
  verify(await published(member), []);
  console.log(`全社論点の下書き・公開・権限 ${checks}/${checks} 件が合格`);
} finally {
  await db.close();
}

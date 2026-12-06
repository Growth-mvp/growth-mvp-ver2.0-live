import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const schema = readFileSync(new URL('../../supabase/schema_remote_20260708.sql', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../../supabase/migrations/20261204000100_org_alignment_topic_publication.sql', import.meta.url), 'utf8');
const manualMigration = readFileSync(new URL('../../supabase/migrations/20261204000300_org_alignment_manual_topic_creation.sql', import.meta.url), 'utf8');
const sharedTopicTable = schema.match(/CREATE TABLE IF NOT EXISTS "public"\."org_alignment_shared_topics" \([\s\S]*?\n\);/u)[0];
const candidateTable = schema.match(/CREATE TABLE IF NOT EXISTS "public"\."org_alignment_stage_reflection_candidates" \([\s\S]*?\n\);/u)[0];
const handoffMigration = readFileSync(new URL('../../supabase/migrations/20261204000200_org_alignment_stage_handoff.sql', import.meta.url), 'utf8');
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

  await db.exec(manualMigration);
  await rejects(asRole('service_role', member, create, [company, member, null]), '42501');
  const [{ id: manualId }] = await asRole('service_role', admin, create, [company, admin, null]);
  verify(await asRole('service_role', admin, 'SELECT request_id FROM public.org_alignment_topic_drafts WHERE topic_id = $1', [manualId]), [{ request_id: null }]);
  verify((await db.query('SELECT related_case_count FROM public.org_alignment_shared_topics WHERE id = $1', [manualId])).rows, [{ related_case_count: 0 }]);
  verify(await asRole('service_role', admin, 'SELECT public.org_alignment_save_topic_draft($1, $2, $3, $4, $5, $6) AS revision',
    [company, admin, manualId, 0, 'save', firstVersion]), [{ revision: 1 }]);
  verify(await asRole('authenticated', member, 'SELECT title FROM public.org_alignment_shared_topics WHERE id = $1', [manualId]), []);
  await rejects(asRole('service_role', admin, 'SELECT public.org_alignment_save_topic_draft($1, $2, $3, $4, $5, $6) AS revision',
    [company, admin, manualId, 0, 'publish', firstVersion]), '40001');
  verify(await asRole('service_role', admin, 'SELECT public.org_alignment_save_topic_draft($1, $2, $3, $4, $5, $6) AS revision',
    [company, admin, manualId, 1, 'publish', firstVersion]), [{ revision: 2 }]);
  verify(await asRole('authenticated', member, 'SELECT title, alignment_result FROM public.org_alignment_shared_topics WHERE id = $1', [manualId]),
    [{ title: firstVersion.title, alignment_result: firstVersion.decision }]);
  verify(await asRole('service_role', admin, 'SELECT public.org_alignment_save_topic_draft($1, $2, $3, $4, $5, $6) AS revision',
    [company, admin, manualId, 2, 'hide', null]), [{ revision: 3 }]);
  verify(await asRole('authenticated', member, 'SELECT title FROM public.org_alignment_shared_topics WHERE id = $1', [manualId]), []);

  await db.exec(`
    ${candidateTable}
    ALTER TABLE public.org_alignment_stage_reflection_candidates ADD PRIMARY KEY (id);
    ALTER TABLE public.org_alignment_stage_reflection_candidates ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.org_alignment_stage_reflection_candidates TO authenticated;
    GRANT SELECT ON public.org_alignment_stage_reflection_candidates TO service_role;
    CREATE POLICY legacy_candidate_access ON public.org_alignment_stage_reflection_candidates TO authenticated
      USING (true) WITH CHECK (true);
    CREATE TABLE public.strategy_data (id uuid PRIMARY KEY, company_id uuid, departments jsonb);
    CREATE TABLE public.okrs (company_id uuid, strategy_id uuid, project_id text, is_deleted boolean);
  `);
  await db.exec(handoffMigration);
  const manager = id(8);
  const strategy = id(9);
  const otherStrategy = id(10);
  const departments = [{ name: '業務部', projects: [{ id: 'saved', title: '正式なプロジェクト' },
    { id: 'stopped', title: '中止したプロジェクト', lifecycle: { status: 'STOPPED' } },
    { id: 'duplicate', title: '重複ID1' }, { id: 'duplicate', title: '重複ID2' }] }];
  await db.query(`INSERT INTO public.company_members VALUES ($1, $2, 'manager')`, [company, manager]);
  await db.query('INSERT INTO public.strategy_data VALUES ($1, $3, $5), ($2, $4, $5)', [strategy, otherStrategy, company, otherCompany, JSON.stringify(departments)]);
  const version = async () => (await db.query('SELECT published_at FROM public.org_alignment_shared_topics WHERE id = $1', [topicId])).rows[0].published_at;
  const send = (stage, time, actor = admin, scope = company, role = 'service_role') => asRole(role, actor,
    'SELECT public.org_alignment_send_stage_handoff($1, $2, $3, $4, $5) AS id', [scope, actor, topicId, stage, time]);
  const adopt = (candidate, stage, time, overrides = {}) => {
    const { actor = manager, scope = company, targetStrategy = strategy, project = 'saved', document = false } = overrides;
    return asRole('service_role', actor, 'SELECT public.org_alignment_adopt_stage_handoff($1, $2, $3, $4, $5, $6, $7, $8) AS destination',
      [scope, actor, candidate, stage, targetStrategy, project, document, time]);
  };
  const oldTime = await version();
  await rejects(send('stage3', oldTime, member), '42501');
  await rejects(send('stage3', oldTime, manager), '42501');
  await rejects(send('stage3', oldTime, outsider, otherCompany), 'P0002');
  await rejects(send('stage3', oldTime, admin, company, 'authenticated'), '42501');
  const [{ id: stage3Id }] = await send('stage3', oldTime);
  verify(await send('stage3', oldTime), [{ id: stage3Id }]);
  const [{ id: stage4Id }] = await send('stage4', oldTime);
  verify((await db.query('SELECT title, summary, owner, due_date::text FROM org_alignment_stage_reflection_candidates WHERE id = $1', [stage4Id])).rows,
    [{ title: '担当を決める', summary: '更新した対応', owner: '業務チーム', due_date: '2027-01-20' }]);
  verify(await asRole('authenticated', admin, 'SELECT id FROM public.org_alignment_stage_reflection_candidates'), []);
  verify(await asRole('authenticated', admin, "UPDATE public.org_alignment_stage_reflection_candidates SET status = 'accepted' RETURNING id"), []);
  await rejects(adopt(stage3Id, 'stage3', oldTime, { actor: member }), '42501');
  await rejects(adopt(stage3Id, 'stage3', oldTime, { actor: outsider, scope: otherCompany }), 'P0002');
  await rejects(adopt(stage3Id, 'stage4', oldTime), 'P0002');
  await rejects(adopt(stage3Id, 'stage3', oldTime, { targetStrategy: otherStrategy }), 'P0002');
  await rejects(adopt(stage3Id, 'stage3', oldTime, { project: 'unsaved' }), 'P0002');
  await rejects(adopt(stage3Id, 'stage3', oldTime, { project: 'stopped' }), 'P0002');
  await rejects(adopt(stage3Id, 'stage3', oldTime, { project: 'duplicate' }), 'P0002');
  await rejects(adopt(stage4Id, 'stage4', oldTime, { document: true }), '40001');
  await rejects(adopt(stage4Id, 'stage4', oldTime), '40001');

  verify(await save(4, 'publish', { ...revision, decision: '改善手順を確定' }), [{ revision: 5 }]);
  const newTime = await version();
  await rejects(send('stage3', oldTime), '40001');
  await rejects(adopt(stage3Id, 'stage3', oldTime), '40001');
  verify(await send('stage3', newTime), [{ id: stage3Id }]);
  await rejects(adopt(stage3Id, 'stage3', oldTime), '40001');
  const destination = { strategyId: strategy, projectId: 'saved', projectTitle: '正式なプロジェクト', departmentName: '業務部' };
  verify(await adopt(stage3Id, 'stage3', newTime), [{ destination }]);
  verify(await adopt(stage3Id, 'stage3', newTime), [{ destination }]);
  await rejects(adopt(stage3Id, 'stage3', newTime, { project: 'another' }), '40001');
  verify(await send('stage4', newTime), [{ id: stage4Id }]);
  await db.query('INSERT INTO public.okrs VALUES ($1, $2, $3, true)', [company, strategy, 'saved']);
  await rejects(adopt(stage4Id, 'stage4', newTime), '40001');
  await db.query('INSERT INTO public.okrs VALUES ($1, $2, $3, false)', [company, strategy, 'saved']);
  verify(await adopt(stage4Id, 'stage4', newTime), [{ destination }]);
  verify((await db.query('SELECT departments FROM public.strategy_data WHERE id = $1', [strategy])).rows[0].departments, departments);

  // 文書型では従来のOKRがある場合でも、保存済みの実行計画書を確かめる。
  await db.exec('CREATE TABLE public.stage4_plan_documents (company_id uuid, strategy_id uuid, project_id text, status text)');
  const otherTopic = (await db.query(`INSERT INTO public.org_alignment_shared_topics
    (company_id, title, status, publication_state, alignment_result, published_at)
    VALUES ($1, '文書型の論点', 'action_planned', 'published', '決めた対応', $2) RETURNING id`, [company, newTime])).rows[0].id;
  const [{ id: documentCandidate }] = await asRole('service_role', admin,
    'SELECT public.org_alignment_send_stage_handoff($1, $2, $3, $4, $5) AS id', [company, admin, otherTopic, 'stage4', newTime]);
  await rejects(adopt(documentCandidate, 'stage4', newTime, { document: true }), '40001');
  await db.query("INSERT INTO public.stage4_plan_documents VALUES ($1, $2, $3, 'GENERATING')", [company, strategy, 'saved']);
  await rejects(adopt(documentCandidate, 'stage4', newTime, { document: true }), '40001');
  await db.query("UPDATE public.stage4_plan_documents SET status = 'DRAFT' WHERE company_id = $1", [company]);
  verify(await adopt(documentCandidate, 'stage4', newTime, { document: true }), [{ destination }]);

  verify(await save(5, 'hide'), [{ revision: 6 }]);
  verify(await published(member), []);
  await rejects(send('stage3', newTime), 'P0002');
  await rejects(adopt(stage3Id, 'stage3', newTime), 'P0002');
  await db.query('DELETE FROM public.org_alignment_requests WHERE id = $1', [resolved]);
  verify((await db.query('SELECT request_id FROM public.org_alignment_topic_drafts WHERE topic_id = $1', [topicId])).rows, [{ request_id: null }]);
  verify((await db.query('SELECT related_case_count FROM public.org_alignment_shared_topics WHERE id = $1', [topicId])).rows, [{ related_case_count: 1 }]);
  verify(await save(6, 'save', revision), [{ revision: 7 }]);
  await rejects(save(7, 'publish', revision), 'P0002');
  verify(await published(member), []);
  verify(await save(7, 'hide'), [{ revision: 8 }]);
  verify(await published(member), []);

  const generatedMigration = readFileSync(new URL('../../supabase/migrations/20261205000100_org_alignment_store_generated_topic.sql', import.meta.url), 'utf8');
  const manualApply = readFileSync(new URL('../../supabase/manual/20261205_org_alignment_store_generated_topic_apply.sql', import.meta.url), 'utf8');
  verify(manualApply.includes(generatedMigration), true);
  const inventory = async () => (await db.query('SELECT (SELECT count(*) FROM public.org_alignment_shared_topics) AS topics, (SELECT count(*) FROM public.org_alignment_topic_drafts) AS drafts')).rows;
  const beforeApply = await inventory();
  await db.exec('CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text)');
  await db.exec(manualApply);
  verify(await inventory(), beforeApply);
  verify((await db.query('SELECT version FROM supabase_migrations.schema_migrations')).rows, [{ version: '20261205000100' }]);

  const storeSql = 'SELECT public.org_alignment_store_generated_topic($1, $2, $3, $4, $5) AS saved';
  const store = (requestId, expectedRevision, input = firstVersion) => asRole('service_role', admin, storeSql,
    [company, admin, requestId, expectedRevision, JSON.stringify(input)]);
  for (const [i, status] of ['pending', 'reviewing', 'scheduled', 'on_hold', 'resolved'].entries()) {
    const requestId = id(30 + i);
    await db.query('INSERT INTO public.org_alignment_requests VALUES ($1, $2, $3)', [requestId, company, status]);
    const [{ saved }] = await store(requestId, null);
    verify(saved.revision, 1);
    await rejects(store(requestId, null), '40001');
    verify((await store(requestId, 1, revision))[0].saved, { topicId: saved.topicId, revision: 2 });
    verify((await db.query('SELECT status FROM public.org_alignment_requests WHERE id = $1', [requestId])).rows, [{ status }]);
    verify((await db.query('SELECT content FROM public.org_alignment_topic_drafts WHERE request_id = $1', [requestId])).rows, [{ content: revision }]);
    verify(await published(member), []);
  }

  const legacyRequest = id(40);
  await db.query("INSERT INTO public.org_alignment_requests VALUES ($1, $2, 'resolved')", [legacyRequest, company]);
  const [{ id: legacyTopic }] = await asRole('service_role', admin, create, [company, admin, legacyRequest]);
  verify((await store(legacyRequest, 0))[0].saved, { topicId: legacyTopic, revision: 1 });
  await asRole('service_role', admin, 'SELECT public.org_alignment_save_topic_draft($1,$2,$3,$4,$5,$6)',
    [company, admin, legacyTopic, 1, 'publish', JSON.stringify(firstVersion)]);
  await rejects(store(legacyRequest, 2), '40001');
  verify((await db.query('SELECT title, publication_state FROM public.org_alignment_shared_topics WHERE id = $1', [legacyTopic])).rows,
    [{ title: firstVersion.title, publication_state: 'published' }]);
  const beforeFailures = await inventory();
  await rejects(store(unresolved, null, {}), '22023');
  // 公開用の器を挿入した後で、私有の本文保存に失敗した場合も両方を取り消す。
  await db.exec("ALTER TABLE public.org_alignment_topic_drafts ADD CHECK (content->>'title' <> '検証用の保存失敗')");
  await rejects(store(unresolved, null, { ...firstVersion, title: '検証用の保存失敗' }), '23514');
  await rejects(store(id(98), null), 'P0002');
  await rejects(asRole('service_role', outsider, storeSql, [otherCompany, outsider, unresolved, null, JSON.stringify(firstVersion)]), 'P0002');
  await rejects(asRole('service_role', member, storeSql, [company, member, unresolved, null, JSON.stringify(firstVersion)]), '42501');
  await rejects(asRole('authenticated', admin, storeSql, [company, admin, unresolved, null, JSON.stringify(firstVersion)]), '42501');
  verify(await inventory(), beforeFailures);

  const conflictCodeMigration = readFileSync(new URL('../../supabase/migrations/20261206000000_pt409_business_conflict_codes.sql', import.meta.url), 'utf8');
  await db.exec(conflictCodeMigration);
  await rejects(asRole('service_role', admin, 'SELECT public.org_alignment_save_topic_draft($1, $2, $3, $4, $5, $6) AS revision',
    [company, admin, manualId, 0, 'publish', firstVersion]), 'PT409');
  await rejects(store(legacyRequest, 2), 'PT409');
  verify((await db.query("SELECT count(*)::int AS n FROM supabase_migrations.schema_migrations WHERE version = '20261206000000'")).rows, [{ n: 1 }]);
  console.log(`全社論点の公開・権限・STAGE3/4への反映 ${checks}/${checks} 件が合格`);
} finally {
  await db.close();
}

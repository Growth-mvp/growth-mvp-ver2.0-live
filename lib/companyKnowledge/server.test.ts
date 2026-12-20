import { loadCompanyKnowledgeContext } from './server';
import { companyKnowledgeSearchTokens } from './retriever';
import type { CompanyKnowledgeRow } from './schema';

const companyId = '11111111-1111-4111-8111-111111111111';
const makeRow = (overrides: Partial<CompanyKnowledgeRow> = {}): CompanyKnowledgeRow => ({
  id: 'row-a', company_id: companyId, topic_key: 'remote-work', kind: 'action_guidelines', title: '架空の在宅方針',
  summary: '架空会社の在宅勤務は週2日まで。', version_no: 1, effective_from: '2026-01-01', effective_until: null,
  expires_at: '2027-01-01T00:00:00.000Z', source_label: '架空会社規程', audience_roles: ['manager'],
  target_job_titles: [], target_grades: [], survey_name: null, survey_period_from: null, survey_period_until: null,
  survey_questions: null, target_population: null, population_count: null, response_count: null, usage_scope: null,
  approval_status: 'approved', created_by: 'admin', created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z', approved_by: 'admin', approved_at: '2026-01-01T00:00:00.000Z',
  revoked_by: null, revoked_at: null, ...overrides,
});

function fakeAdmin(rows: CompanyKnowledgeRow[], targetVerified = true, chunkRows: Record<string, unknown>[] = [], simulateRpcPrefilter = false) {
  const knowledgeFilters: [string, unknown][] = [];
  const profileFilters: [string, unknown][] = [];
  const rpcCalls: Array<[string, Record<string, unknown>]> = [];
  const admin = {
    from(table: string) {
      const filters = table === 'user_company_profiles' ? profileFilters : knowledgeFilters;
      const chain: Record<string, (...args: any[]) => any> = {};
      chain.select = () => chain;
      chain.eq = (field: string, value: unknown) => { filters.push([field, value]); return chain; };
      chain.maybeSingle = async () => ({ data: { job_title: '営業部長', grade_label: 'G3', knowledge_target_verified_at: targetVerified ? '2026-01-01T00:00:00.000Z' : null }, error: null });
      chain.limit = async () => ({ data: rows, error: null });
      return chain;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push([name, args]);
      const queryTokens = new Set((args.p_tokens as string[]) ?? []);
      const data = simulateRpcPrefilter ? chunkRows.map((row) => {
        const searchTokens = companyKnowledgeSearchTokens(`${row.heading ?? ''} ${row.content ?? ''}`);
        const matchScore = searchTokens.filter((token) => queryTokens.has(token)).length;
        return { ...row, match_score: matchScore };
      }).filter((row) => Number(row.match_score) > 0).sort((a, b) => Number(b.match_score) - Number(a.match_score)).slice(0, Number(args.p_limit)) : chunkRows;
      return { data, error: null };
    },
  };
  return { admin: admin as any, knowledgeFilters, profileFilters, rpcCalls };
}

describe('loadCompanyKnowledgeContext', () => {
  it('loads only this company, then filters for the authenticated member before producing model context', async () => {
    const { admin, knowledgeFilters, profileFilters } = fakeAdmin([
      makeRow(), makeRow({ id: 'other-company', company_id: '22222222-2222-4222-8222-222222222222', summary: '他社の秘密' }),
      makeRow({ id: 'wrong-target', target_job_titles: ['開発職'], summary: '対象外の秘密' }),
      makeRow({ id: 'draft', approval_status: 'draft', approved_at: null, summary: '未承認の秘密' }),
    ]);
    const context = await loadCompanyKnowledgeContext(admin, {
      companyId, userId: 'member-a', memberRole: 'manager', question: '在宅勤務は何日ですか', consultationQuery: '会社方針 在宅勤務は何日ですか', now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(knowledgeFilters).toEqual([['company_id', companyId], ['approval_status', 'approved']]);
    expect(profileFilters).toEqual([['company_id', companyId], ['user_id', 'member-a']]);
    expect(context).toContain('架空会社の在宅勤務は週2日まで。');
    expect(context).not.toMatch(/他社の秘密|対象外の秘密|未承認の秘密/u);
  });

  it('does not query company data for unrelated questions and emits no-match guidance for expired knowledge', async () => {
    const { admin, knowledgeFilters } = fakeAdmin([
      makeRow({ expires_at: '2026-05-01T00:00:00.000Z', summary: '期限切れの秘密' }),
    ]);
    expect(await loadCompanyKnowledgeContext(admin, {
      companyId, userId: 'member-a', memberRole: 'manager', question: 'こんにちは', consultationQuery: 'こんにちは',
    })).toBe('');
    expect(knowledgeFilters).toEqual([]);
    const context = await loadCompanyKnowledgeContext(admin, {
      companyId, userId: 'member-a', memberRole: 'manager', question: '会社方針を教えて', consultationQuery: '会社方針を教えて', now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(context).toBe('');
    expect(context).not.toContain('期限切れの秘密');
  });

  it('adds no company material for an unrelated turn, even when approved material exists', async () => {
    const { admin, rpcCalls } = fakeAdmin([
      makeRow({ id: 'eval-overview', topic_key: 'eval-overview', kind: 'evaluation_criteria', title: '架空の評価制度', summary: '成果、業務遂行、共通貢献を評価する。', audience_roles: ['admin', 'manager', 'member'] }),
    ]);
    const context = await loadCompanyKnowledgeContext(admin, {
      companyId, userId: 'member-a', memberRole: 'member', question: '今日は疲れた。少し話を聞いてほしい',
      consultationQuery: '今日は疲れた。少し話を聞いてほしい', now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(context).toBe('');
    expect(rpcCalls).toHaveLength(0);
  });

  it('adds only the approved material that matches the consultation, never a uniform overview', async () => {
    const { admin, rpcCalls } = fakeAdmin([
      makeRow({ id: 'action', topic_key: 'action', kind: 'action_guidelines', title: '架空の行動指針', summary: '顧客の課題を先に確認し、部署を越えて協力する。', audience_roles: ['admin', 'manager', 'member'] }),
      makeRow({ id: 'eval-overview', topic_key: 'eval-overview', kind: 'evaluation_criteria', title: '架空の評価制度', summary: '成果、業務遂行、共通貢献を評価する。', audience_roles: ['admin', 'manager', 'member'] }),
      makeRow({ id: 'survey-private', topic_key: 'survey-private', kind: 'survey_summary', title: '管理者限定の調査', summary: '閲覧制限された調査情報。', audience_roles: ['admin'] }),
      makeRow({ id: 'expired-overview', topic_key: 'expired-overview', kind: 'action_guidelines', title: '期限切れ指針', summary: '期限切れの秘密。', expires_at: '2026-05-01T00:00:00.000Z', audience_roles: ['admin', 'manager', 'member'] }),
    ]);
    const context = await loadCompanyKnowledgeContext(admin, {
      companyId, userId: 'member-a', memberRole: 'member', question: '行動指針に沿って、他部署へ協力する考え方を教えて',
      consultationQuery: '行動指針に沿って、他部署へ協力する考え方を教えて', now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(context).toContain('顧客の課題を先に確認');
    expect(context).not.toContain('成果、業務遂行、共通貢献を評価する');
    expect(context).not.toContain('閲覧制限された調査情報');
    expect(context).not.toContain('期限切れの秘密');
    expect(rpcCalls).toHaveLength(1);
  });

  it('never retrieves legacy action_guidelines rows as company knowledge', async () => {
    const { admin } = fakeAdmin([
      makeRow({ id: 'legacy', topic_key: 'legacy', kind: 'official_policy', title: '旧経営方針', summary: '旧方針の秘密本文。', audience_roles: ['admin', 'manager', 'member'] }),
    ]);
    const context = await loadCompanyKnowledgeContext(admin, {
      companyId, userId: 'member-a', memberRole: 'admin', question: '経営方針を教えて', consultationQuery: '経営方針を教えて', now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(context).not.toContain('旧方針の秘密本文');
  });

  it('does not treat self-reported title or grade as an approved target', async () => {
    const { admin } = fakeAdmin([makeRow({ kind: 'internal_regulation', target_job_titles: ['営業部長'], summary: '対象限定の秘密' })], false);
    const context = await loadCompanyKnowledgeContext(admin, {
      companyId, userId: 'member-a', memberRole: 'manager', question: '在宅勤務', consultationQuery: '在宅勤務', now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(context).not.toContain('対象限定の秘密');
  });

  it('allows admin to retrieve same-company approved target-scoped knowledge when the profile target mismatches', async () => {
    const scoped = makeRow({ kind: 'internal_regulation', title: '対象規程', summary: '成果50点。', target_job_titles: ['設計職'], audience_roles: ['admin', 'manager', 'member'] });
    const admin = await loadCompanyKnowledgeContext(fakeAdmin([scoped], false).admin, { companyId, userId: 'member-a', memberRole: 'admin', question: '社内規程の配点', consultationQuery: '社内規程の配点', now: new Date('2026-06-01T00:00:00.000Z') });
    const manager = await loadCompanyKnowledgeContext(fakeAdmin([scoped], false).admin, { companyId, userId: 'member-a', memberRole: 'manager', question: '社内規程の配点', consultationQuery: '社内規程の配点', now: new Date('2026-06-01T00:00:00.000Z') });
    expect(admin).toContain('成果50点');
    expect(manager).not.toContain('成果50点');
  });

  it('allows general employees to read shared evaluation criteria when their target profile is unverified and avoids personal applicability claims', async () => {
    const criteria = makeRow({ kind: 'evaluation_criteria', title: '職種別評価基準', summary: '営業、設計、制作の共通制度。', target_job_titles: ['営業'], target_grades: ['G3'], audience_roles: ['admin', 'manager', 'member'] });
    const context = await loadCompanyKnowledgeContext(fakeAdmin([criteria], false).admin, { companyId, userId: 'member-a', memberRole: 'member', question: '登録済み人事評価基準の項目を教えて', consultationQuery: '登録済み人事評価基準の項目を教えて', now: new Date('2026-06-01T00:00:00.000Z') });
    expect(context).toContain('営業、設計、制作の共通制度。');
    expect(context).toContain('資料の条件が利用者に当てはまるかは断定しないでください');
    expect(context).toContain('資料の条件が利用者に当てはまるかは断定しないでください');
  });

  it('does not silently convert company knowledge read failures into a no-match response', async () => {
    const admin = { from: () => { const chain: any = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: null, error: null }), limit: async () => ({ data: null, error: { code: 'DB_FAIL' } }) }; return chain; } };
    await expect(loadCompanyKnowledgeContext(admin as any, { companyId, userId: 'member-a', memberRole: 'admin', question: '会社方針', consultationQuery: '会社方針' })).rejects.toMatchObject({ stage: 'approved_items_read' });
  });

  it('passes only a bounded lexical candidate set to the RAG context after the company filters', async () => {
    const { admin, rpcCalls } = fakeAdmin([], true, [{
      item_id: 'item-a', kind: 'internal_regulation', title: '架空の勤務規程', source_label: '架空規程 p.3', version_no: 2,
      effective_from: '2026-01-01', effective_until: null, expires_at: '2027-01-01T00:00:00.000Z',
      target_job_titles: [], target_grades: [], chunk_id: 'chunk-a', heading: '在宅勤務', content: '在宅勤務は週2日までです。', source_ref: 'p.3', match_score: 2,
      survey_name: null, survey_period_from: null, survey_period_until: null, target_population: null,
      population_count: null, response_count: null, usage_scope: null,
    }]);
    const context = await loadCompanyKnowledgeContext(admin, {
      companyId, userId: 'member-a', memberRole: 'manager', question: '在宅勤務の上限は？', consultationQuery: '在宅勤務の上限は？', now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(rpcCalls[0][0]).toBe('search_company_knowledge_chunks');
    expect(rpcCalls[0][1]).toMatchObject({ p_company_id: companyId, p_member_role: 'manager', p_target_verified: true, p_limit: 100 });
    expect(context).toContain('在宅勤務は週2日までです。');
    expect(context).toContain('架空規程 p.3');
  });

  it('passes the stored survey scale values to model context and suppresses unconfirmed rates', async () => {
    const metrics = { metrics: { dataRowCount: 25, numericQuestions: [{ question: '連携実感', count: 25, mean: 2.68, scale: '1〜5', scaleMin: 1, scaleMax: 5, distribution: { '1': 3, '2': 9, '3': 8, '4': 4, '5': 1 }, suggestedDirection: 'higher_positive', direction: 'unknown', directionConfirmed: false, favorablePercentage: null, unfavorablePercentage: null }], freeTextQuestions: [] }, generalizedTopics: '', excludedChunkKeys: [] };
    const row = makeRow({ kind: 'survey_summary', title: '架空調査', audience_roles: ['admin'], survey_metrics: metrics as any });
    const context = await loadCompanyKnowledgeContext(fakeAdmin([row]).admin, { companyId, userId: 'member-a', memberRole: 'admin', question: 'アンケートの連携実感平均値と尺度を教えて', consultationQuery: 'アンケートの連携実感平均値と尺度を教えて', now: new Date('2026-06-01T00:00:00.000Z') });
    expect(context).toContain('有効回答数: 25');
    expect(context).toContain('平均値: 2.68');
    expect(context).toContain('尺度: 1〜5（1〜5）');
    expect(context).toContain('尺度方向: 未確認');
    expect(context).toContain('肯定率: 未算出');
    expect(context).not.toContain('肯定率: 80%');
  });

  it('searches three approved Journal sources for a natural company-growth question without explicit category terms', async () => {
    const { admin, rpcCalls } = fakeAdmin([], true, [
      { item_id: 'policy', kind: 'action_guidelines', title: '株式会社ジャーナル 経営方針', source_label: '経営計画', version_no: 1, effective_from: '2026-01-01', effective_until: null, expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'policy', heading: '宅配事業の成長', content: '新聞配達事業への依存を減らし、宅配事業を新たな収益の柱に育てる。', source_ref: '経営計画', match_score: 11 },
      { item_id: 'evaluation', kind: 'evaluation_criteria', title: '人事評価基準', source_label: '人事評価基準 v1', version_no: 1, effective_from: '2026-01-01', effective_until: null, expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'evaluation', heading: '評価の重点', content: '既存事業の売上達成や配達品質への評価が高く、新規事業への挑戦は十分に評価されていない。', source_ref: '第2章', match_score: 8 },
      { item_id: 'survey', kind: 'survey_summary', title: '新規事業に関する社員アンケート', source_label: '2026年調査', version_no: 1, effective_from: '2026-01-01', effective_until: null, expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'survey', heading: '集計事実・未確認仮説', content: 'プログラム計算された集計: 宅配事業への挑戦が評価されない36件/36件、有効回答数36、分母36。未確認のAI仮説: 既存事業を優先する評価構造が新規事業を妨げている可能性。', source_ref: '設問別集計', survey_name: '新規事業に関する社員アンケート', survey_period_from: '2026-01-01', survey_period_until: '2026-01-31', target_population: '全社員', population_count: 60, response_count: 36, usage_scope: '経営改善', match_score: 12 },
    ]);
    const query = 'なぜ当社の宅配事業は経営者が期待するほど成長しないのでしょうか？';
    const context = await loadCompanyKnowledgeContext(admin, { companyId, userId: 'member-a', memberRole: 'manager', question: query, consultationQuery: query, now: new Date('2026-06-01T00:00:00.000Z') });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0][1].p_tokens).toContain('宅配');
    expect(context).toContain('新聞配達事業への依存を減らし');
    expect(context).toContain('新規事業への挑戦は十分に評価されていない');
    expect(context).toContain('36件/36件');
    expect(context).toContain('AIによる仮説は未確認の仮説として、確認済みの事実とは分けて');
  });

  it('retrieves fictional evaluation, policy and survey evidence for the three reported questions and exposes privacy-safe diagnostics', async () => {
    const docs = [
      makeRow({ id: 'fiction-evaluation', topic_key: 'fiction-evaluation', kind: 'evaluation_criteria', title: '人事評価基準 営業・設計・制作', source_label: '架空の評価基準', summary: '職種別の営業・設計・制作の評価項目と配点。', target_job_titles: ['営業部長'], target_grades: ['G3'] }),
      makeRow({ id: 'fiction-policy', topic_key: 'fiction-policy', kind: 'action_guidelines', title: '経営方針と重点施策', source_label: '架空の経営方針', summary: '受注前の連携と採算確認を重点施策とする。' }),
      makeRow({ id: 'fiction-survey', topic_key: 'fiction-survey', kind: 'survey_summary', title: '受注前の連携・採算に関するアンケート集計', source_label: '架空の集計', summary: '受注前連携に関する設問別の回答数と平均値。', survey_name: '受注前の連携・採算', population_count: 30, response_count: 25 }),
    ];
    const chunks = [
      { item_id: 'fiction-evaluation', kind: 'evaluation_criteria', title: '人事評価基準 営業・設計・制作', source_label: '架空の評価基準 p.2', version_no: 1, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: ['営業部長'], target_grades: ['G3'], chunk_id: 'fiction-eval-sales', heading: '営業の受注金額', content: '資料箇所: 営業の受注金額と粗利の確保を40点で評価する。', source_ref: 'p.2' },
      { item_id: 'fiction-evaluation', kind: 'evaluation_criteria', title: '人事評価基準 営業・設計・制作', source_label: '架空の評価基準 p.3', version_no: 1, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: ['営業部長'], target_grades: ['G3'], chunk_id: 'fiction-eval-design', heading: '設計の受注前検討工数', content: '資料箇所: 設計は受注前検討工数と提案品質を30点で評価する。', source_ref: 'p.3' },
      { item_id: 'fiction-evaluation', kind: 'evaluation_criteria', title: '人事評価基準 営業・設計・制作', source_label: '架空の評価基準 p.4', version_no: 1, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: ['営業部長'], target_grades: ['G3'], chunk_id: 'fiction-eval-production', heading: '制作の実際原価と共通貢献', content: '資料箇所: 制作の実際原価管理は20点、共通貢献は10点で評価する。', source_ref: 'p.4' },
      { item_id: 'fiction-policy', kind: 'action_guidelines', title: '経営方針と重点施策', source_label: '架空の経営方針 p.1', version_no: 1, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'fiction-policy-chunk', heading: '重点施策', content: '資料箇所: 受注前の連携と採算確認を重点施策として進める。', source_ref: 'p.1' },
      { item_id: 'fiction-survey', kind: 'survey_summary', title: '受注前の連携・採算に関するアンケート集計', source_label: '架空の集計', version_no: 1, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'fiction-survey-chunk', heading: '受注前連携の設問別集計', content: '資料箇所: 有効回答25人。連携設問の平均値は2.68。回答者の負担と受注前情報の不足が複数の自由記述で一般化テーマになった。', source_ref: '集計済み設問別結果' },
    ].map((row) => ({ ...row, survey_name: null, survey_period_from: null, survey_period_until: null, target_population: null, population_count: null, response_count: null, usage_scope: null }));
    const questions = [
      '登録済みの人事評価基準、営業・設計・制作の評価項目と配点を、資料に書かれた事実だけで整理してください。',
      '営業の受注金額、設計の受注前検討工数、制作の実際原価、共通貢献の配点を教えてください。',
      '経営方針、人事評価基準、アンケートを踏まえ、受注前の連携を妨げている仕組み上の要因を説明してください。',
    ];
    const expectedChunks = [
      ['fiction-eval-sales', 'fiction-eval-design', 'fiction-eval-production'],
      ['fiction-eval-sales', 'fiction-eval-design', 'fiction-eval-production'],
      ['fiction-policy-chunk', 'fiction-survey-chunk', 'fiction-eval-sales'],
    ];
    for (let i = 0; i < questions.length; i += 1) {
      let diagnostics: any;
      const { admin } = fakeAdmin(docs, true, chunks, true);
      const context = await loadCompanyKnowledgeContext(admin, { companyId, userId: 'member-a', memberRole: 'manager', question: questions[i], consultationQuery: questions[i], now: new Date('2026-06-01T00:00:00.000Z'), onDiagnostics: (value) => { diagnostics = value; } });
      expect(context).not.toBe('');
      for (const chunkId of expectedChunks[i]) expect(context).toContain(chunkId === 'fiction-eval-sales' ? '40点' : chunkId === 'fiction-eval-design' ? '30点で評価する' : chunkId === 'fiction-eval-production' ? '共通貢献は10点' : chunkId === 'fiction-policy-chunk' ? '重点施策として' : '平均値は2.68');
      expect(diagnostics.selectedItemCount).toBe(3);
      expect(diagnostics.rpcCandidatesByKind.evaluation_criteria).toBe(3);
      expect(diagnostics.evaluation.finalContextItems).toBeGreaterThan(0);
      expect(JSON.stringify(diagnostics)).not.toMatch(/fiction|40点|受注前/u);
      if (i === 2) {
        expect(diagnostics.finalContextByKind).toMatchObject({ action_guidelines: 1, evaluation_criteria: 2, survey_summary: 1 });
      }
    }
  });

  it('does not treat legacy Japanese imports sharing the fallback material topic key as revisions of each other', async () => {
    const sharedTopicDocs = [
      makeRow({ id: 'legacy-evaluation', topic_key: 'material', kind: 'evaluation_criteria', title: '人事評価基準 営業・設計・制作', summary: '成果50点、業務遂行30点、共通貢献20点。', version_no: 2, audience_roles: ['admin', 'manager', 'member'] }),
      makeRow({ id: 'legacy-evaluation-v1', topic_key: 'material', kind: 'evaluation_criteria', title: '人事評価基準 営業・設計・制作', summary: '旧版の評価点。', version_no: 1, audience_roles: ['admin', 'manager', 'member'] }),
      makeRow({ id: 'legacy-policy', topic_key: 'material', kind: 'action_guidelines', title: '経営方針と重点施策', summary: '受注前の施工条件確認、受注採算モニタリング、BIM連携拡大。', audience_roles: ['admin', 'manager', 'member'] }),
      makeRow({ id: 'legacy-survey', topic_key: 'material', kind: 'survey_summary', title: '受注前の連携・採算アンケート集計', summary: '方針納得度4.12、連携実感2.68、評価反映実感2.64。', audience_roles: ['admin', 'manager', 'member'] }),
    ];
    let diagnostics: any;
    const sharedTopicChunks = [
      { item_id: 'legacy-evaluation', kind: 'evaluation_criteria', title: '人事評価基準 営業・設計・制作', source_label: '架空評価基準', version_no: 2, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'legacy-eval-current', heading: '評価項目と配点', content: '人事評価基準の成果50点、業務遂行30点、共通貢献20点。', source_ref: 'p.1', auto_safety_status: 'safe' },
      { item_id: 'legacy-policy', kind: 'action_guidelines', title: '経営方針と重点施策', source_label: '架空方針書', version_no: 1, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'legacy-policy-chunk', heading: '重点施策', content: '経営方針は受注前の施工条件確認、受注採算モニタリング、BIM連携拡大。', source_ref: 'p.1', auto_safety_status: 'safe' },
      { item_id: 'legacy-survey', kind: 'survey_summary', title: '受注前の連携・採算アンケート集計', source_label: '架空集計', version_no: 1, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'legacy-survey-chunk', heading: '設問別集計', content: '社員アンケートの方針納得度4.12、連携実感2.68、評価反映実感2.64。', source_ref: '集計表', survey_name: '架空調査', survey_period_from: '2026-01-01', survey_period_until: '2026-01-31', target_population: '社員', population_count: 30, response_count: 25, usage_scope: '組織改善', auto_safety_status: 'safe' },
    ];
    const { admin } = fakeAdmin(sharedTopicDocs, true, sharedTopicChunks, true);
    const query = '経営方針、人事評価基準、社員アンケートを踏まえ、受注前の連携を妨げている仕組み上の要因は何でしょうか。資料で確認できる事実と仮説を分けてください。';
    const context = await loadCompanyKnowledgeContext(admin, { companyId, userId: 'member-a', memberRole: 'admin', question: query, consultationQuery: query, now: new Date('2026-06-01T00:00:00.000Z'), onDiagnostics: (value) => { diagnostics = value; } });
    expect(context).toContain('成果50点、業務遂行30点、共通貢献20点');
    expect(context).toContain('受注前の施工条件確認、受注採算モニタリング、BIM連携拡大');
    expect(context).toContain('方針納得度4.12、連携実感2.68、評価反映実感2.64');
    expect(diagnostics.selectedByKind).toMatchObject({ evaluation_criteria: 2, action_guidelines: 1, survey_summary: 1 });
    expect(diagnostics.eligibleByKind).toMatchObject({ evaluation_criteria: 1, action_guidelines: 1, survey_summary: 1 });
    expect(diagnostics.excludedByKind.evaluation_criteria.superseded_topic_version).toBe(1);
    expect(diagnostics.rpcCandidatesByKind).toMatchObject({ evaluation_criteria: 1, action_guidelines: 1, survey_summary: 1 });
    expect(diagnostics.rerankedByKind).toMatchObject({ evaluation_criteria: 1, action_guidelines: 1, survey_summary: 1 });
    expect(diagnostics.finalContextByKind).toMatchObject({ evaluation_criteria: 1, action_guidelines: 1, survey_summary: 1 });
    expect(JSON.stringify(diagnostics)).not.toMatch(/legacy-|成果50点|BIM|4\.12/u);
  });
});

describe('judged selection of company material', () => {
  const rows = () => [
    makeRow({ id: 'action', topic_key: 'action', kind: 'action_guidelines', title: '架空の行動指針', summary: '顧客の課題を先に確認し、部署を越えて協力する。', audience_roles: ['admin', 'manager', 'member'] }),
    makeRow({ id: 'eval', topic_key: 'eval', kind: 'evaluation_criteria', title: '架空の評価制度', summary: '成果、業務遂行、共通貢献を評価する。', audience_roles: ['admin', 'manager', 'member'] }),
  ];
  const chunks = (evalScore: number) => [
    { item_id: 'action', kind: 'action_guidelines', title: '架空の行動指針', source_label: '架空', version_no: 1, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'action-c', heading: '本文', content: '顧客の課題を先に確認し、部署を越えて協力する。', source_ref: 'p.1', match_score: 2 },
    { item_id: 'eval', kind: 'evaluation_criteria', title: '架空の評価制度', source_label: '架空', version_no: 1, effective_from: '2026-01-01', expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'eval-c', heading: '本文', content: '成果、業務遂行、共通貢献を評価する。', source_ref: 'p.2', match_score: evalScore },
  ];
  const question = '上司との関係に悩んでいる';
  const run = async (judge: Parameters<typeof loadCompanyKnowledgeContext>[1]['judge'], evalScore = 1) => {
    const fake = fakeAdmin(rows(), true, chunks(evalScore), false);
    const context = await loadCompanyKnowledgeContext(fake.admin, {
      companyId, userId: 'member-a', memberRole: 'member', question, consultationQuery: question, judge, now: new Date('2026-06-01T00:00:00.000Z'),
    });
    return { context, rpcCalls: fake.rpcCalls };
  };

  it('adds only the items the judgement selected', async () => {
    const { context } = await run(async () => ({ relevant: true, clarify: false, itemIds: ['action'], searchTerms: ['協力'] }));
    expect(context).toContain('顧客の課題を先に確認');
    expect(context).not.toContain('成果、業務遂行、共通貢献を評価する');
  });

  it('adds nothing when the judgement finds no relevant material or the consultation is still vague', async () => {
    expect(await run(async () => ({ relevant: false, clarify: false, itemIds: [], searchTerms: [] }))).toMatchObject({ context: '' });
    const vague = await run(async () => ({ relevant: false, clarify: true, itemIds: ['action'], searchTerms: [] }));
    expect(vague).toMatchObject({ context: '' });
    expect(vague.rpcCalls).toHaveLength(0);
  });

  it('keeps only keyword matches that are not single generic hits when the judgement is unavailable', async () => {
    const { context } = await run(async () => null, 1);
    expect(context).toContain('顧客の課題を先に確認');
    expect(context).not.toContain('成果、業務遂行、共通貢献を評価する');
  });

  it('does not call the judgement with an empty catalog', async () => {
    const judge = jest.fn(async () => ({ relevant: true, clarify: false, itemIds: ['x'], searchTerms: [] }));
    const fake = fakeAdmin([], true, [], false);
    await expect(loadCompanyKnowledgeContext(fake.admin, { companyId, userId: 'member-a', memberRole: 'member', question, consultationQuery: question, judge })).resolves.toBe('');
    expect(judge).not.toHaveBeenCalled();
  });
});

describe('judged selection of survey questions', () => {
  const surveyRow = () => makeRow({
    id: 'survey', topic_key: 'survey', kind: 'survey_summary', title: '社員意識調査2026（架空）', summary: '2026年の集計。',
    audience_roles: ['admin', 'manager', 'member'], survey_questions: ['上司は自分の意見を聞いてくれる', '業務量は適切である'],
  });
  const surveyChunk = (chunkId: string, question: string) => ({
    item_id: 'survey', kind: 'survey_summary', title: '社員意識調査2026（架空）', source_label: '架空', version_no: 1, effective_from: '2026-01-01',
    expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: chunkId, heading: 'アンケート集計（数値設問）',
    content: `分類: 社員アンケートのプログラム計算済み集計（事実）\n設問: ${question}\n有効回答数: 60\n肯定率: 40%`, source_ref: 'survey', match_score: 1,
  });
  it('keeps only the survey questions that match a term the judgement proposed', async () => {
    const fake = fakeAdmin([surveyRow()], true, [surveyChunk('q-boss', '上司は自分の意見を聞いてくれる'), surveyChunk('q-load', '業務量は適切である')], false);
    const context = await loadCompanyKnowledgeContext(fake.admin, {
      companyId, userId: 'member-a', memberRole: 'member', question: '上司に何を言っても聞いてもらえません', consultationQuery: '上司に何を言っても聞いてもらえません',
      judge: async () => ({ relevant: true, clarify: false, itemIds: ['survey'], searchTerms: ['上司', '意見'] }),
      now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(context).toContain('上司は自分の意見を聞いてくれる');
    expect(context).not.toContain('業務量は適切である');
  });
});

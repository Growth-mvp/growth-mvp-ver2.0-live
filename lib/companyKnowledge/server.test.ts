import { loadCompanyKnowledgeContext } from './server';
import type { CompanyKnowledgeRow } from './schema';

const companyId = '11111111-1111-4111-8111-111111111111';
const makeRow = (overrides: Partial<CompanyKnowledgeRow> = {}): CompanyKnowledgeRow => ({
  id: 'row-a', company_id: companyId, topic_key: 'remote-work', kind: 'official_policy', title: '架空の在宅方針',
  summary: '架空会社の在宅勤務は週2日まで。', version_no: 1, effective_from: '2026-01-01', effective_until: null,
  expires_at: '2027-01-01T00:00:00.000Z', source_label: '架空会社規程', audience_roles: ['manager'],
  target_job_titles: [], target_grades: [], survey_name: null, survey_period_from: null, survey_period_until: null,
  survey_questions: null, target_population: null, population_count: null, response_count: null, usage_scope: null,
  approval_status: 'approved', created_by: 'admin', created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z', approved_by: 'admin', approved_at: '2026-01-01T00:00:00.000Z',
  revoked_by: null, revoked_at: null, ...overrides,
});

function fakeAdmin(rows: CompanyKnowledgeRow[], targetVerified = true, chunkRows: Record<string, unknown>[] = []) {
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
    async rpc(name: string, args: Record<string, unknown>) { rpcCalls.push([name, args]); return { data: chunkRows, error: null }; },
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
    expect(context).toContain('現在の利用者に適用される承認済み情報');
    expect(context).not.toContain('期限切れの秘密');
  });

  it('does not treat self-reported title or grade as an approved target', async () => {
    const { admin } = fakeAdmin([makeRow({ target_job_titles: ['営業部長'], summary: '対象限定の秘密' })], false);
    const context = await loadCompanyKnowledgeContext(admin, {
      companyId, userId: 'member-a', memberRole: 'manager', question: '在宅勤務', consultationQuery: '在宅勤務', now: new Date('2026-06-01T00:00:00.000Z'),
    });
    expect(context).not.toContain('対象限定の秘密');
  });

  it('passes only a bounded lexical candidate set to the RAG context after the company filters', async () => {
    const { admin, rpcCalls } = fakeAdmin([], true, [{
      item_id: 'item-a', kind: 'internal_regulation', title: '架空の勤務規程', source_label: '架空規程 p.3', version_no: 2,
      effective_from: '2026-01-01', effective_until: null, expires_at: '2027-01-01T00:00:00.000Z',
      target_job_titles: [], target_grades: [], chunk_id: 'chunk-a', heading: '在宅勤務', content: '在宅勤務は週2日までです。', source_ref: 'p.3',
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

  it('searches three approved Journal sources for a natural company-growth question without explicit category terms', async () => {
    const { admin, rpcCalls } = fakeAdmin([], true, [
      { item_id: 'policy', kind: 'official_policy', title: '株式会社ジャーナル 経営方針', source_label: '経営計画', version_no: 1, effective_from: '2026-01-01', effective_until: null, expires_at: '2027-01-01T00:00:00.000Z', target_job_titles: [], target_grades: [], chunk_id: 'policy', heading: '宅配事業の成長', content: '新聞配達事業への依存を減らし、宅配事業を新たな収益の柱に育てる。', source_ref: '経営計画', match_score: 11 },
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
    expect(context).toContain('プログラム計算された回答件数・割合とAIによる未確認仮説');
  });
});

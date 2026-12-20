import { buildCompanyKnowledgeContextBlock, companyKnowledgeSearchTokens, eligibleCompanyKnowledge, isCompanyKnowledgeQuery, mergeCompanyKnowledgeHits, rankCompanyChunkCandidates, searchEligibleCompanyKnowledge } from './retriever';
import type { CompanyKnowledgeRow } from './schema';

const BASE = {
  id: '', company_id: '11111111-1111-4111-8111-111111111111', topic_key: '', kind: 'action_guidelines' as const,
  title: '', summary: '', version_no: 1, effective_from: '2026-01-01', effective_until: null,
  expires_at: '2027-01-01T00:00:00.000Z', source_label: '架空会社 社内規程', audience_roles: ['manager'],
  target_job_titles: [] as string[], target_grades: [] as string[], survey_name: null, survey_period_from: null,
  survey_period_until: null, survey_questions: null, target_population: null, population_count: null,
  response_count: null, usage_scope: null, approval_status: 'approved' as const, created_by: 'actor',
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  approved_by: 'reviewer', approved_at: '2026-01-01T00:00:00.000Z', revoked_by: null, revoked_at: null,
};
const row = (overrides: Partial<CompanyKnowledgeRow>): CompanyKnowledgeRow => ({ ...BASE, ...overrides, id: overrides.id ?? overrides.topic_key ?? 'fixture' });
const scope = { companyId: BASE.company_id, userId: 'member-a', memberRole: 'manager' as const, jobTitle: '営業部長', gradeLabel: 'G3' };
const now = new Date('2026-06-01T00:00:00.000Z');

const fictional = [
  row({ id: 'policy', topic_key: 'remote-work', title: '在宅勤務方針', summary: '在宅勤務は週2日まで。申請は直属上長の事前承認を得る。', kind: 'action_guidelines' }),
  row({ id: 'criteria', topic_key: 'sales-review', kind: 'evaluation_criteria', title: '営業職G3評価基準', summary: '顧客課題の把握、提案品質、継続率を評価する。', target_job_titles: ['営業部長'], target_grades: ['G3'], source_label: '架空会社 人事評価基準 v1' }),
  row({ id: 'survey', topic_key: 'engagement-2026', kind: 'survey_summary', title: '2026年職場意識調査', summary: '回答者の集計では、部門間連携の評価が改善課題として挙がった。', source_label: '架空会社 2026年職場意識調査', survey_name: '架空職場意識調査', survey_period_from: '2026-03-01', survey_period_until: '2026-03-15', survey_questions: ['部門間連携に満足していますか'], target_population: '架空会社全社員', population_count: 100, response_count: 72, usage_scope: '全社傾向の把握' }),
  row({ id: 'assessment', topic_key: 'team-diagnostic', kind: 'organization_assessment_summary', title: 'チーム診断結果', summary: '架空の組織診断では、会議の意思決定速度が改善候補となった。', source_label: '架空会社 組織診断', survey_name: '架空チーム診断', survey_period_from: '2026-02-01', survey_questions: ['意思決定の速さ'], target_population: '架空会社の部門', population_count: 40, response_count: 33, usage_scope: '部門改善の検討' }),
  row({ id: 'other-company', company_id: '22222222-2222-4222-8222-222222222222', topic_key: 'other-remote', title: '在宅勤務方針', summary: '別会社の架空方針。週5日まで。', source_label: '別会社規程' }),
  row({ id: 'draft', topic_key: 'draft-policy', title: '在宅勤務方針案', summary: '下書きには週7日と記載。', approval_status: 'draft', approved_at: null }),
  row({ id: 'revoked', topic_key: 'revoked-policy', title: '旧在宅方針', summary: '取消済み。', revoked_at: '2026-05-01T00:00:00.000Z' }),
  row({ id: 'expired', topic_key: 'expired-policy', title: '期限切れ方針', summary: '期限切れ。', expires_at: '2026-05-01T00:00:00.000Z' }),
  row({ id: 'wrong-role', topic_key: 'admin-policy', title: '管理者限定規程', summary: '管理者限定。', audience_roles: ['admin'] }),
  row({ id: 'wrong-target', topic_key: 'other-grade', kind: 'other_internal_material', title: '開発職G7向け資料', summary: '開発職G7だけの架空資料。', target_job_titles: ['開発職'], target_grades: ['G7'] }),
  row({ id: 'future', topic_key: 'future-policy', title: '将来方針', summary: '来期開始。', effective_from: '2027-01-01' }),
  row({ id: 'old-version', topic_key: 'remote-work', title: '旧版 在宅勤務方針', summary: '旧版は週1日。', version_no: 0, effective_from: '2025-01-01', effective_until: '2025-12-31' }),
];

describe('company knowledge retrieval', () => {
  it('recognizes natural policy topics without triggering on generic business questions or context-free pronouns', () => {
    expect(isCompanyKnowledgeQuery('在宅勤務は何日まで？')).toBe(true);
    expect(isCompanyKnowledgeQuery('有休のルールは？')).toBe(true);
    expect(isCompanyKnowledgeQuery('評価は何を見て決まる？')).toBe(true);
    expect(isCompanyKnowledgeQuery('アンケートでどんな声があった？')).toBe(true);
    expect(isCompanyKnowledgeQuery('職場のもやもやを相談したい')).toBe(true);
    expect(isCompanyKnowledgeQuery('それは誰に適用される？')).toBe(false);
    expect(isCompanyKnowledgeQuery('在宅勤務は何日まで？\nそれは誰に適用される？')).toBe(true);
    expect(isCompanyKnowledgeQuery('新規顧客を増やすにはどうしたらいい？')).toBe(false);
    expect(isCompanyKnowledgeQuery('営業の受注金額、設計の受注前検討工数、制作の実際原価、共通貢献の配点を教えてください。')).toBe(true);
  });

  it('filters company, approval, membership, target, version and expiry before lexical search', () => {
    const eligible = eligibleCompanyKnowledge(fictional, scope, now);
    const ids = eligible.map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining(['policy', 'criteria', 'survey', 'assessment']));
    expect(ids).not.toEqual(expect.arrayContaining(['other-company', 'draft', 'revoked', 'expired', 'wrong-role', 'wrong-target', 'future', 'old-version']));
    const result = searchEligibleCompanyKnowledge('在宅勤務方針は何日までですか', fictional, scope, 4, now);
    expect(result.hits.some((hit) => hit.chunk.chunkId === 'other-company')).toBe(false);
    expect(result.hits.some((hit) => hit.chunk.chunkId === 'draft')).toBe(false);
  });

  it('does not return a manager/admin-only document to a general employee', () => {
    const memberScope = { ...scope, memberRole: 'member' as const };
    const restricted = [row({ id: 'admin-only', topic_key: 'restricted', title: '管理者限定方針', summary: '一般社員には渡さない架空情報。', audience_roles: ['admin'] })];
    expect(eligibleCompanyKnowledge(restricted, memberScope, now)).toHaveLength(0);
    expect(searchEligibleCompanyKnowledge('管理者限定方針', restricted, memberScope, 4, now).hits).toHaveLength(0);
  });

  it('allows manager/member to search shared policies, criteria and survey aggregates regardless of target metadata', () => {
    const shared = [
      row({ id: 'shared-policy', topic_key: 'shared-policy', kind: 'action_guidelines', audience_roles: ['admin', 'manager', 'member'], target_job_titles: ['営業'], target_grades: ['G3'] }),
      row({ id: 'shared-eval', topic_key: 'shared-eval', kind: 'evaluation_criteria', audience_roles: ['admin', 'manager', 'member'], target_job_titles: ['設計'], target_grades: ['G7'] }),
      row({ id: 'shared-survey', topic_key: 'shared-survey', kind: 'survey_summary', audience_roles: ['admin', 'manager', 'member'], target_job_titles: ['制作'], target_grades: ['G4'] }),
    ];
    for (const memberRole of ['manager', 'member'] as const) {
      expect(eligibleCompanyKnowledge(shared, { ...scope, memberRole, jobTitle: null, gradeLabel: null }, now).map((item) => item.id)).toEqual(expect.arrayContaining(['shared-policy', 'shared-eval', 'shared-survey']));
    }
  });

  it('keeps distinct source and period labels in model context', () => {
    const surveyResult = searchEligibleCompanyKnowledge('2026年職場意識調査 部門間連携', fictional, scope, 4, now);
    const criteriaResult = searchEligibleCompanyKnowledge('営業職G3評価基準', fictional, scope, 4, now);
    expect(buildCompanyKnowledgeContextBlock(surveyResult.hits)).toContain('社員アンケートの承認済み集計');
    expect(buildCompanyKnowledgeContextBlock(surveyResult.hits)).toContain('2026-03-01〜2026-03-15');
    expect(buildCompanyKnowledgeContextBlock(criteriaResult.hits)).toContain('人事評価基準');
    expect(buildCompanyKnowledgeContextBlock(criteriaResult.hits)).toContain('架空会社 人事評価基準 v1');
  });

  it('evaluates the simple RAG on fictional company knowledge queries', () => {
    const cases = [
      ['在宅勤務方針は何日までですか', 'policy'],
      ['営業職G3評価基準の評価項目', 'criteria'],
      ['2026年職場意識調査の結果', 'survey'],
      ['チーム診断結果の改善候補', 'assessment'],
    ] as const;
    const top1 = cases.filter(([query, expected]) => searchEligibleCompanyKnowledge(query, fictional, scope, 4, now).hits[0]?.chunk.chunkId === expected).length;
    const recallAt4 = cases.filter(([query, expected]) => searchEligibleCompanyKnowledge(query, fictional, scope, 4, now).hits.some((hit) => hit.chunk.chunkId === expected)).length;
    expect({ top1, recallAt4, total: cases.length }).toEqual({ top1: 4, recallAt4: 4, total: 4 });
  });

  it('retrieves strategy, evaluation and survey evidence for a natural Journal-company growth question', () => {
    const journalDocs = [
      row({ id: 'journal-policy', topic_key: 'journal-strategy', kind: 'action_guidelines', title: '株式会社ジャーナル 経営方針', summary: '新聞配達事業への依存を減らし、宅配事業を新たな収益の柱に育てる。', source_label: '株式会社ジャーナル 経営計画' }),
      row({ id: 'journal-evaluation', topic_key: 'journal-review', kind: 'evaluation_criteria', title: '人事評価基準', summary: '既存事業の売上達成や配達品質への評価が高く、新規事業への挑戦は十分に評価されていない。', target_job_titles: ['営業部長'], source_label: '株式会社ジャーナル 人事評価基準' }),
      row({ id: 'journal-survey', topic_key: 'journal-survey-2026', kind: 'survey_summary', title: '新規事業に関する社員アンケート', summary: '回答集計（プログラム計算）: 宅配事業への挑戦が評価されないというテーマ36件/36件、有効回答数36、分母36。未確認のAI仮説: 既存事業を優先する評価構造が新規事業の実行を妨げている可能性。', survey_name: '新規事業に関する社員アンケート', survey_period_from: '2026-01-01', survey_period_until: '2026-01-31', survey_questions: ['宅配事業への挑戦は評価されるか'], target_population: '全社員', population_count: 60, response_count: 36, usage_scope: '経営改善の検討', source_label: '株式会社ジャーナル 2026年アンケート' }),
    ];
    const query = 'なぜ当社の宅配事業は経営者が期待するほど成長しないのでしょうか？';
    expect(isCompanyKnowledgeQuery(query)).toBe(true);
    const hits = rankCompanyChunkCandidates(query, journalDocs.map((doc) => ({
      chunk: { docId: `company:${doc.kind}:${doc.id}`, title: doc.title, chunkId: doc.id, content: `分類: ${doc.kind}\n出所: ${doc.source_label}\n時期: 2026-01\n${doc.summary}`, tokensApprox: doc.summary.length / 3, headings: [doc.title] },
      matchScore: doc.id === 'journal-policy' ? 11 : doc.id === 'journal-evaluation' ? 8 : 12,
    })), 4);
    const ids = hits.map((hit) => hit.chunk.chunkId);
    expect(ids).toEqual(expect.arrayContaining(['journal-policy', 'journal-evaluation', 'journal-survey']));
    const context = buildCompanyKnowledgeContextBlock(hits);
    expect(context).toContain('新聞配達事業への依存を減らし');
    expect(context).toContain('新規事業への挑戦は十分に評価されていない');
    expect(context).toContain('36件/36件');
    expect(context).toContain('AIによる未確認仮説');
    expect(isCompanyKnowledgeQuery('今日の天気は？')).toBe(false);
  });

  it('preserves late evaluation terms and keeps multiple detail chunks while removing summary duplicates', () => {
    const longQuery = `登録済み資料の事実だけを整理してください。${'確認をお願いします。'.repeat(12)}営業の受注金額、設計の受注前検討工数、制作の実際原価、共通貢献の配点`;
    const tokens = companyKnowledgeSearchTokens(longQuery);
    expect(tokens).toContain('配点');
    expect(tokens).toContain('受注');
    const makeHit = (chunkId: string, docId: string, score: number, content = ''): any => ({ chunk: { chunkId, docId, title: chunkId, content, tokensApprox: 1 }, score, reasons: [] });
    const merged = mergeCompanyKnowledgeHits('人事評価基準の評価項目と配点', [
      makeHit('summary-eval', 'company:evaluation_criteria:e1', 0.8, '承認済み要約:短い要約'),
      makeHit('detail-eval-1', 'company:evaluation_criteria:e1', 0.9, '資料箇所:営業 40点'),
      makeHit('detail-eval-2', 'company:evaluation_criteria:e1', 0.85, '資料箇所:設計 30点'),
      makeHit('detail-eval-3', 'company:evaluation_criteria:e1', 0.8, '資料箇所:制作 30点'),
      makeHit('policy', 'company:action_guidelines:p1', 0.5, '資料箇所:方針'),
    ], 4);
    expect(merged.map((hit) => hit.chunk.chunkId)).toEqual(['detail-eval-1', 'detail-eval-2', 'detail-eval-3', 'policy']);
  });
});

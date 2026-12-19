import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RagChunk } from '@/lib/rag/types';
import { buildCompanyKnowledgeContextBlock, companyKnowledgeSearchTokens, isCompanyKnowledgeQuery, rankCompanyChunkCandidates, searchEligibleCompanyKnowledge } from './retriever';
import type { CompanyKnowledgeRow } from './schema';

const KNOWLEDGE_COLUMNS = [
  'id', 'company_id', 'topic_key', 'kind', 'title', 'summary', 'version_no', 'effective_from', 'effective_until',
  'expires_at', 'source_label', 'audience_roles', 'target_job_titles', 'target_grades', 'survey_name',
  'survey_period_from', 'survey_period_until', 'survey_questions', 'target_population', 'population_count',
  'response_count', 'usage_scope', 'approval_status', 'approved_at', 'revoked_at',
].join(',');

/** Each question gets a fresh company-scoped read; dynamic approved content is never cached. */
export async function loadCompanyKnowledgeContext(
  admin: SupabaseClient,
  params: { companyId: string; userId: string; memberRole: 'admin' | 'manager' | 'member'; question: string; consultationQuery: string; now?: Date },
): Promise<string> {
  const consultationQuery = params.consultationQuery.trim() || params.question;
  if (!isCompanyKnowledgeQuery(params.question) && !isCompanyKnowledgeQuery(consultationQuery)) return '';
  const [profileResult, knowledgeResult] = await Promise.all([
    admin.from('user_company_profiles').select('job_title, grade_label, knowledge_target_verified_at')
      .eq('company_id', params.companyId).eq('user_id', params.userId).maybeSingle(),
    admin.from('company_knowledge_items').select(KNOWLEDGE_COLUMNS)
      .eq('company_id', params.companyId).eq('approval_status', 'approved').limit(500),
  ]);
  if (knowledgeResult.error) return buildCompanyKnowledgeContextBlock([]);

  const scope = {
    companyId: params.companyId,
    userId: params.userId,
    memberRole: params.memberRole,
    jobTitle: profileResult.error || !profileResult.data?.knowledge_target_verified_at ? null : (profileResult.data.job_title ?? null),
    gradeLabel: profileResult.error || !profileResult.data?.knowledge_target_verified_at ? null : (profileResult.data.grade_label ?? null),
  } as const;
  const legacy = searchEligibleCompanyKnowledge(
    consultationQuery,
    (knowledgeResult.data ?? []) as unknown as CompanyKnowledgeRow[],
    scope,
    8,
    params.now ?? new Date(),
  );
  const adminClient = admin as SupabaseClient & { rpc?: (name: string, args: Record<string, unknown>) => Promise<{ data: any[] | null; error: unknown }> };
  const tokens = companyKnowledgeSearchTokens(consultationQuery);
  let chunkHits: ReturnType<typeof rankCompanyChunkCandidates> = [];
  if (tokens.length && typeof adminClient.rpc === 'function') {
    const { data, error } = await adminClient.rpc('search_company_knowledge_chunks', {
      p_company_id: params.companyId,
      p_member_role: params.memberRole,
      p_job_title: scope.jobTitle,
      p_grade_label: scope.gradeLabel,
      p_target_verified: Boolean(scope.jobTitle || scope.gradeLabel),
      p_tokens: tokens,
      p_limit: 100,
    });
    if (!error && data?.length) {
      const chunks: Array<{ chunk: RagChunk; matchScore: number }> = data.map((row: Record<string, any>) => {
        const category = row.kind === 'evaluation_criteria' ? '人事評価基準'
          : row.kind === 'survey_summary' ? '社員アンケートの承認済み集計'
            : row.kind === 'organization_assessment_summary' ? '組織アセスメントの承認済み集計'
              : row.kind === 'internal_regulation' ? '社内規程'
                : row.kind === 'other_internal_material' ? 'その他の社内資料' : '会社の正式方針';
        const content = [
          `分類: ${category}`, `名称: ${row.title}`, `出所: ${row.source_label}`,
          `時期: ${row.kind === 'survey_summary' || row.kind === 'organization_assessment_summary'
            ? `${row.survey_period_from ?? '未確認'}${row.survey_period_until ? `〜${row.survey_period_until}` : ''}`
            : `${row.effective_from}${row.effective_until ? `〜${row.effective_until}` : '以降'}`}`,
          `版: ${row.version_no}`, `対象: ${[...(row.target_job_titles ?? []), ...(row.target_grades ?? []).map((grade: string) => `等級${grade}`)].join('・') || '限定指定なし'}`,
          ...(row.survey_name ? [`調査名: ${row.survey_name}`, `対象: ${row.target_population}`, `母数: ${row.population_count}、回答数: ${row.response_count}`, `利用範囲: ${row.usage_scope}`] : []),
          `資料箇所: ${row.source_ref || '未確認'}`, `区分: ${row.heading}`, row.content,
        ].join('\n');
        const chunk: RagChunk = {
          docId: `company:${row.kind}:${row.item_id}`,
          title: `${category}：${row.title}（${row.heading}）`, chunkId: row.chunk_id,
          content, tokensApprox: Math.ceil(content.length / 3.5), headings: [category, row.title, row.heading],
        };
        return { chunk, matchScore: Number(row.match_score) || 0 };
      });
      chunkHits = rankCompanyChunkCandidates(consultationQuery, chunks, 8);
    }
  }
  const hits = [...legacy.hits, ...chunkHits]
    .sort((left, right) => right.score - left.score)
    .filter((hit, index, all) => all.findIndex((candidate) => candidate.chunk.chunkId === hit.chunk.chunkId) === index)
    .slice(0, 4);
  return buildCompanyKnowledgeContextBlock(hits);
}

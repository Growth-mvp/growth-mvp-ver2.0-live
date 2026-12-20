import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RagChunk } from '@/lib/rag/types';
import { buildCompanyKnowledgeContextBlock, companyKnowledgeExclusionReasons, companyKnowledgeKindLabel, companyKnowledgeSearchTokens, eligibleCompanyKnowledge, isCompanyKnowledgeQuery, mergeCompanyKnowledgeHits, rankCompanyChunkCandidates, searchEligibleCompanyKnowledge } from './retriever';
import type { CompanyKnowledgeRow } from './schema';
import type { CompanyKnowledgeExclusionReason } from './retriever';
import type { CompanyKnowledgeCatalogItem, CompanyKnowledgeIntent } from './queryIntent';
import { hasCompanyReference } from '@/lib/ceoChat/contextSelection';

const KNOWLEDGE_COLUMNS = [
  'id', 'company_id', 'topic_key', 'kind', 'title', 'summary', 'version_no', 'effective_from', 'effective_until',
  'expires_at', 'source_label', 'audience_roles', 'target_job_titles', 'target_grades', 'survey_name',
  'survey_period_from', 'survey_period_until', 'survey_questions', 'target_population', 'population_count',
  'response_count', 'usage_scope', 'survey_metrics', 'approval_status', 'approved_at', 'revoked_at',
].join(',');

// Without a relevance judgement, a chunk needs at least this many distinct keyword matches.
const LEXICAL_MIN_MATCHES = 2;
const MAX_CONTEXT_HITS = 6;

export type CompanyKnowledgeRetrievalDiagnostics = {
  selectedItemCount: number;
  selectedByKind: Partial<Record<CompanyKnowledgeRow['kind'], number>>;
  eligibleByKind: Partial<Record<CompanyKnowledgeRow['kind'], number>>;
  excludedByKind: Partial<Record<CompanyKnowledgeRow['kind'], Partial<Record<CompanyKnowledgeExclusionReason, number>>>>;
  rpcCandidatesByKind: Partial<Record<CompanyKnowledgeRow['kind'], number>>;
  rerankedByKind: Partial<Record<CompanyKnowledgeRow['kind'], number>>;
  finalContextByKind: Partial<Record<CompanyKnowledgeRow['kind'], number>>;
  evaluation: { eligibleItems: number; rpcCandidateChunks: number; rerankedChunks: number; finalContextItems: number; exclusionReason: string };
};

type KnowledgeSearchRow = {
  item_id: string; chunk_id: string; kind: CompanyKnowledgeRow['kind']; title: string; source_label: string; version_no: number;
  effective_from: string | null; effective_until: string | null; expires_at: string; target_job_titles: string[]; target_grades: string[];
  heading: string; content: string; source_ref: string | null; survey_name: string | null; survey_period_from: string | null;
  survey_period_until: string | null; target_population: string | null; population_count: number | null; response_count: number | null;
  usage_scope: string | null; survey_metrics: unknown; match_score: number | string | null;
};

const countsByKind = (kinds: string[]) => kinds.reduce<Partial<Record<CompanyKnowledgeRow['kind'], number>>>((counts, kind) => {
  counts[kind as CompanyKnowledgeRow['kind']] = (counts[kind as CompanyKnowledgeRow['kind']] ?? 0) + 1;
  return counts;
}, {});

const itemIdOf = (docId: string) => docId.split(':')[2] ?? '';

/** A survey chunk is evidence for one question; it is kept only when that question matches a search term. */
function surveyQuestionMatches(chunk: RagChunk, terms: readonly string[]): boolean {
  if (!chunk.docId.startsWith('company:survey_summary:')) return true;
  const question = chunk.content.split('\n').find((line) => line.startsWith('設問: '))?.slice('設問: '.length);
  return Boolean(question) && terms.some((term) => question!.includes(term));
}

/**
 * Each question gets a fresh company-scoped read; dynamic approved content is never cached.
 * `judge` sees only the approved summaries this member may access. Its answer decides which items may be
 * used; without an answer, a stricter keyword search is used. A "no relevant material" answer adds nothing.
 */
export async function loadCompanyKnowledgeContext(
  admin: SupabaseClient,
  params: {
    companyId: string; userId: string; memberRole: 'admin' | 'manager' | 'member'; question: string; consultationQuery: string;
    judge?: (catalog: CompanyKnowledgeCatalogItem[]) => Promise<CompanyKnowledgeIntent | null>;
    now?: Date; onDiagnostics?: (diagnostics: CompanyKnowledgeRetrievalDiagnostics) => void;
  },
): Promise<string> {
  const consultationQuery = params.consultationQuery.trim() || params.question;
  const hasCompanyCue = isCompanyKnowledgeQuery(params.question) || isCompanyKnowledgeQuery(consultationQuery) || hasCompanyReference(consultationQuery);
  if (!params.judge && !hasCompanyCue) return '';
  const [profileResult, knowledgeResult] = await Promise.all([
    admin.from('user_company_profiles').select('job_title, grade_label, knowledge_target_verified_at')
      .eq('company_id', params.companyId).eq('user_id', params.userId).maybeSingle(),
    admin.from('company_knowledge_items').select(KNOWLEDGE_COLUMNS)
      .eq('company_id', params.companyId).eq('approval_status', 'approved').limit(500),
  ]);
  if (knowledgeResult.error) throw Object.assign(new Error('company_knowledge_read_failed'), { stage: 'approved_items_read' });
  if (profileResult.error) throw Object.assign(new Error('company_knowledge_profile_read_failed'), { stage: 'member_target_read' });

  const scope = {
    companyId: params.companyId,
    userId: params.userId,
    memberRole: params.memberRole,
    jobTitle: profileResult.error || !profileResult.data?.knowledge_target_verified_at ? null : (profileResult.data.job_title ?? null),
    gradeLabel: profileResult.error || !profileResult.data?.knowledge_target_verified_at ? null : (profileResult.data.grade_label ?? null),
  } as const;
  const now = params.now ?? new Date();
  const knowledgeRows = (knowledgeResult.data ?? []) as unknown as CompanyKnowledgeRow[];
  const eligibleRows = eligibleCompanyKnowledge(knowledgeRows, scope, now);
  const adminClient = admin as SupabaseClient & { rpc?: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown[] | null; error: unknown }> };

  let selected: Set<string> | null = null;
  let searchTerms: string[] = [];
  if (params.judge) {
    if (eligibleRows.length === 0) return '';
    const catalog = eligibleRows.map((row) => ({
      id: row.id, kind: row.kind, title: row.title, summary: row.summary,
      surveyQuestions: row.kind === 'survey_summary' ? row.survey_questions : null,
    }));
    const judgement = await params.judge(catalog);
    if (judgement && (judgement.clarify || judgement.itemIds.length === 0)) return '';
    if (judgement) {
      selected = new Set(judgement.itemIds);
      searchTerms = judgement.searchTerms;
    } else if (!hasCompanyCue) {
      return '';
    }
  }

  const searchQuery = selected && searchTerms.length ? searchTerms.join(' ') : consultationQuery;
  const minMatches = selected ? 1 : LEXICAL_MIN_MATCHES;
  const legacySearch = searchEligibleCompanyKnowledge(searchQuery, knowledgeRows, scope, 8, now);
  const searchTokens = companyKnowledgeSearchTokens(searchQuery);
  let rpcRows: KnowledgeSearchRow[] = [];
  let chunkHits: ReturnType<typeof rankCompanyChunkCandidates> = [];
  if (searchTokens.length && typeof adminClient.rpc === 'function') {
    const { data, error } = await adminClient.rpc('search_company_knowledge_chunks', {
      p_company_id: params.companyId,
      p_member_role: params.memberRole,
      p_job_title: scope.jobTitle,
      p_grade_label: scope.gradeLabel,
      p_target_verified: Boolean(scope.jobTitle || scope.gradeLabel),
      p_tokens: searchTokens,
      p_limit: 100,
    });
    if (error) throw Object.assign(new Error('company_knowledge_search_failed'), { stage: 'chunk_search' });
    if (data?.length) {
      rpcRows = data as KnowledgeSearchRow[];
      const chunks: Array<{ chunk: RagChunk; matchScore: number }> = rpcRows
        .map((row) => {
          const category = companyKnowledgeKindLabel(row.kind);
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
        })
        .filter((candidate) => candidate.matchScore >= minMatches && (!selected || selected.has(itemIdOf(candidate.chunk.docId))))
        .filter((candidate) => !selected || !searchTerms.length || surveyQuestionMatches(candidate.chunk, searchTerms));
      chunkHits = rankCompanyChunkCandidates(searchQuery, chunks, 8);
    }
  }
  // Survey items are judged question by question, so their item-level summary is never used for a judged consultation.
  const legacyHits = legacySearch.hits.filter((hit) => !selected || (selected.has(itemIdOf(hit.chunk.docId)) && !hit.chunk.docId.startsWith('company:survey_summary:')));
  const hits = mergeCompanyKnowledgeHits(searchQuery, [...legacyHits, ...chunkHits], MAX_CONTEXT_HITS);

  const selectedByKind = countsByKind(knowledgeRows.map((row) => row.kind));
  const eligibleByKind = countsByKind(legacySearch.eligibleRows.map((row) => row.kind));
  const excludedByKind: CompanyKnowledgeRetrievalDiagnostics['excludedByKind'] = {};
  for (const exclusion of companyKnowledgeExclusionReasons(knowledgeRows, scope, now)) {
    const counts = excludedByKind[exclusion.kind] ?? {};
    counts[exclusion.reason] = (counts[exclusion.reason] ?? 0) + 1;
    excludedByKind[exclusion.kind] = counts;
  }
  const rpcCandidatesByKind = countsByKind(rpcRows.map((row) => row.kind));
  const rerankedByKind = countsByKind(chunkHits.map((hit) => hit.chunk.docId.split(':')[1] ?? 'other_internal_material'));
  const finalContextByKind = countsByKind(hits.map((hit) => hit.chunk.docId.split(':')[1] ?? 'other_internal_material'));
  const evaluationRows = knowledgeRows.filter((row) => row.kind === 'evaluation_criteria');
  const eligibleEvaluationItems = legacySearch.eligibleRows.filter((row) => row.kind === 'evaluation_criteria').length;
  const evaluationRpcCandidates = rpcRows.filter((row) => row.kind === 'evaluation_criteria').length;
  const evaluationReranked = chunkHits.filter((hit) => hit.chunk.docId.includes('company:evaluation_criteria:')).length;
  const evaluationInFinal = hits.filter((hit) => hit.chunk.docId.includes('company:evaluation_criteria:')).length;
  let evaluationExclusionReason = evaluationInFinal ? 'included' : 'not_applicable';
  if (!evaluationInFinal && evaluationRows.length) {
    const mismatch = evaluationRows.find((row) => !row.audience_roles.includes(params.memberRole))
      ? 'audience_role'
      : evaluationRows.find((row) => row.target_job_titles.length && !row.target_job_titles.some((title) => title.normalize('NFKC').trim().toLocaleLowerCase('ja-JP') === (scope.jobTitle ?? '').normalize('NFKC').trim().toLocaleLowerCase('ja-JP')))
        ? 'target_job_title'
        : evaluationRows.find((row) => row.target_grades.length && !row.target_grades.some((grade) => grade.normalize('NFKC').trim().toLocaleLowerCase('ja-JP') === (scope.gradeLabel ?? '').normalize('NFKC').trim().toLocaleLowerCase('ja-JP')))
          ? 'target_grade' : null;
    evaluationExclusionReason = mismatch ?? (eligibleEvaluationItems === 0 ? 'inactive_or_not_applicable' : evaluationRpcCandidates === 0 ? 'no_rpc_candidate_or_db_limit' : evaluationReranked === 0 ? 'reranker_top_k' : 'merged_top_k');
  }
  params.onDiagnostics?.({
    selectedItemCount: knowledgeRows.length, selectedByKind, eligibleByKind, excludedByKind, rpcCandidatesByKind, rerankedByKind, finalContextByKind,
    evaluation: { eligibleItems: eligibleEvaluationItems, rpcCandidateChunks: evaluationRpcCandidates, rerankedChunks: evaluationReranked, finalContextItems: evaluationInFinal, exclusionReason: evaluationExclusionReason },
  });
  if (!hits.length) return '';
  const verifiedJob = profileResult.data?.knowledge_target_verified_at ? profileResult.data.job_title?.trim() : null;
  const verifiedGrade = profileResult.data?.knowledge_target_verified_at ? profileResult.data.grade_label?.trim() : null;
  const memberHint = verifiedJob || verifiedGrade
    ? `【利用者の確認済み職種・等級】${[verifiedJob, verifiedGrade ? `等級${verifiedGrade}` : null].filter(Boolean).join(' / ')}。資料に該当する条件がある場合だけ、その範囲を参考にしてください。`
    : '【利用者の確認済み職種・等級】未確認です。資料の条件が利用者に当てはまるかは断定しないでください。';
  return [buildCompanyKnowledgeContextBlock(hits), memberHint].join('\n\n');
}

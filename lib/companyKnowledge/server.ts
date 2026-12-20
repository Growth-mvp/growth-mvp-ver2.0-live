import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RagChunk } from '@/lib/rag/types';
import { buildCompanyKnowledgeContextBlock, companyKnowledgeExclusionReasons, companyKnowledgeSearchTokens, isCompanyKnowledgeQuery, mergeCompanyKnowledgeHits, rankCompanyChunkCandidates, searchEligibleCompanyKnowledge } from './retriever';
import type { CompanyKnowledgeRow } from './schema';
import type { CompanyKnowledgeExclusionReason } from './retriever';
import type { CompanyKnowledgeIntent } from './queryIntent';
import { hasCompanyReference } from '@/lib/ceoChat/contextSelection';
import { formatSurveyNumericQuestion, type SurveyMetrics } from './surveyAnalytics';

const KNOWLEDGE_COLUMNS = [
  'id', 'company_id', 'topic_key', 'kind', 'title', 'summary', 'version_no', 'effective_from', 'effective_until',
  'expires_at', 'source_label', 'audience_roles', 'target_job_titles', 'target_grades', 'survey_name',
  'survey_period_from', 'survey_period_until', 'survey_questions', 'target_population', 'population_count',
  'response_count', 'usage_scope', 'survey_metrics', 'approval_status', 'approved_at', 'revoked_at',
].join(',');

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

/** Each question gets a fresh company-scoped read; dynamic approved content is never cached. */
export async function loadCompanyKnowledgeContext(
  admin: SupabaseClient,
  params: { companyId: string; userId: string; memberRole: 'admin' | 'manager' | 'member'; question: string; consultationQuery: string; intent?: Promise<CompanyKnowledgeIntent | null>; includeCompanyBasics?: boolean; now?: Date; onDiagnostics?: (diagnostics: CompanyKnowledgeRetrievalDiagnostics) => void },
): Promise<string> {
  const consultationQuery = params.consultationQuery.trim() || params.question;
  const hasCompanyCue = isCompanyKnowledgeQuery(params.question) || isCompanyKnowledgeQuery(consultationQuery) || hasCompanyReference(consultationQuery);
  // Without a company cue, company data is read only when the intent call judges the consultation relevant.
  let intent: CompanyKnowledgeIntent | null = null;
  if (!hasCompanyCue) {
    intent = params.intent ? await params.intent : null;
    if (!intent?.relevant) return '';
  }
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
  const knowledgeRows = (knowledgeResult.data ?? []) as unknown as CompanyKnowledgeRow[];
  const adminClient = admin as SupabaseClient & { rpc?: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown[] | null; error: unknown }> };

  const runSearch = async (query: string) => {
    const legacySearch = searchEligibleCompanyKnowledge(query, knowledgeRows, scope, 8, params.now ?? new Date());
    const searchTokens = companyKnowledgeSearchTokens(query);
    let rows: KnowledgeSearchRow[] = [];
    let rankedChunks: ReturnType<typeof rankCompanyChunkCandidates> = [];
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
        rows = data as KnowledgeSearchRow[];
        const chunks: Array<{ chunk: RagChunk; matchScore: number }> = rows.map((row) => {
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
            ...(((row.survey_metrics as { metrics?: SurveyMetrics } | null)?.metrics?.numericQuestions ?? []).map((metric) => formatSurveyNumericQuestion(metric))),
            `資料箇所: ${row.source_ref || '未確認'}`, `区分: ${row.heading}`, row.content,
          ].join('\n');
          const chunk: RagChunk = {
            docId: `company:${row.kind}:${row.item_id}`,
            title: `${category}：${row.title}（${row.heading}）`, chunkId: row.chunk_id,
            content, tokensApprox: Math.ceil(content.length / 3.5), headings: [category, row.title, row.heading],
          };
          return { chunk, matchScore: Number(row.match_score) || 0 };
        });
        rankedChunks = rankCompanyChunkCandidates(query, chunks, 8);
      }
    }
    return { legacyHits: legacySearch.hits, legacyEligible: legacySearch.eligibleRows, rows, rankedChunks };
  };

  // Keyword retrieval runs while the Luna intent call is in flight; the intent result is awaited only afterwards.
  const keyword = await runSearch(consultationQuery);
  if (hasCompanyCue) intent = params.intent ? await params.intent : null;
  const expansionTerms = intent?.relevant ? intent.searchTerms.join(' ') : '';
  const expansion = expansionTerms ? await runSearch(expansionTerms) : null;
  const legacy = { hits: [...keyword.legacyHits, ...(expansion?.legacyHits ?? [])], eligibleRows: keyword.legacyEligible };
  const rpcRows = [...keyword.rows, ...(expansion?.rows ?? [])];
  const chunkHits = [...keyword.rankedChunks, ...(expansion?.rankedChunks ?? [])];
  const queryForRetrieval = [consultationQuery, expansionTerms].filter(Boolean).join('\n');
  const hits = mergeCompanyKnowledgeHits(queryForRetrieval, [...legacy.hits, ...chunkHits], 6);
  const selectedByKind = countsByKind(knowledgeRows.map((row) => row.kind));
  const eligibleByKind = countsByKind(legacy.eligibleRows.map((row) => row.kind));
  const excludedByKind: CompanyKnowledgeRetrievalDiagnostics['excludedByKind'] = {};
  for (const exclusion of companyKnowledgeExclusionReasons(knowledgeRows, scope, params.now ?? new Date())) {
    const counts = excludedByKind[exclusion.kind] ?? {};
    counts[exclusion.reason] = (counts[exclusion.reason] ?? 0) + 1;
    excludedByKind[exclusion.kind] = counts;
  }
  const rpcCandidatesByKind = countsByKind(rpcRows.map((row) => row.kind));
  const rerankedByKind = countsByKind(chunkHits.map((hit) => hit.chunk.docId.split(':')[1] ?? 'other_internal_material'));
  const finalKinds = hits.map((hit) => hit.chunk.docId.split(':')[1] ?? 'other_internal_material');
  const finalContextByKind = countsByKind(finalKinds);
  const evaluationRows = knowledgeRows.filter((row) => row.kind === 'evaluation_criteria');
  const eligibleEvaluationItems = legacy.eligibleRows.filter((row) => row.kind === 'evaluation_criteria').length;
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
  const verifiedJob = profileResult.data?.knowledge_target_verified_at ? profileResult.data.job_title?.trim() : null;
  const verifiedGrade = profileResult.data?.knowledge_target_verified_at ? profileResult.data.grade_label?.trim() : null;
  const memberHint = verifiedJob || verifiedGrade
    ? `【職種別項目を整理する任意のヒント】社内確認済み職種・等級: ${[verifiedJob, verifiedGrade ? `等級${verifiedGrade}` : null].filter(Boolean).join(' / ')}。これは資料へのアクセス条件ではありません。資料内に複数職種の基準があれば全体を説明し、該当する記載だけを本人向けの参考として先に整理してください。資料に明記されていない適用関係は推測しないでください。`
    : '【職種別項目を整理する任意のヒント】利用者の職種・等級は未確認です。職種別の基準が資料にあれば職種ごとに分けて説明し、本人に該当する項目は断定しないでください。';
  // Build a small, fresh company overview from currently eligible approved summaries.
  // It is intentionally not persisted, so revocation, expiry, scope changes and replacement
  // are reflected on the next request and restricted summaries cannot outlive their source.
  const basicsKinds: CompanyKnowledgeRow['kind'][] = ['official_policy', 'evaluation_criteria', 'survey_summary'];
  const basics = basicsKinds.flatMap((kind) => {
    const row = [...legacy.eligibleRows]
      .filter((candidate) => candidate.kind === kind && candidate.summary.trim())
      .sort((a, b) => b.version_no - a.version_no || (b.effective_from ?? '').localeCompare(a.effective_from ?? ''))[0];
    return row ? [{ kind, row }] : [];
  });
  const basicsBlock = params.includeCompanyBasics && basics.length ? `【会社の基本情報（現在参照可能な承認済み要約）】\n${basics.map(({ kind, row }) => {
    const label = kind === 'official_policy' ? '経営方針' : kind === 'evaluation_criteria' ? '人事評価制度' : '社員アンケート';
    const summary = row.summary.slice(0, 1000);
    const date = kind === 'survey_summary'
      ? `${row.survey_period_from ?? '時期未確認'}${row.survey_period_until ? `〜${row.survey_period_until}` : ''}`
      : `${row.effective_from ?? '適用開始日未確認'}${row.effective_until ? `〜${row.effective_until}` : row.effective_from ? '以降' : ''}`;
    return `- ${label}「${row.title}」（${date}）\n  ${summary}${row.summary.length > 1000 ? '…（要約を短縮）' : ''}`;
  }).join('\n')}\n\nこの基本情報は相談に関係する場合だけ使い、毎回引用したり、相談者に会社の考えを押し付けたりしないでください。資料の記述を事実、そこからの推測を仮説として扱ってください。気持ちや体験を話している相談では、会社の基本情報を引用しないでください（相談者が評価基準・方針・アンケートなどの話題を出した場合を除く）。数値（平均値・割合など）は、相談者が数字や資料を尋ねた場合だけ示してください。会社の方針を回答の結論や説教の根拠にしないでください。` : '';
  if (hits.length) return [basicsBlock, buildCompanyKnowledgeContextBlock(hits), memberHint].filter(Boolean).join('\n\n');
  const guidance = knowledgeRows.length === 0
    ? '承認済み会社ナレッジが見つかりません。会話添付が必要という意味ではありません。会社管理者へ登録状況を確認してください。'
    : legacy.eligibleRows.length === 0
      ? '登録資料はありますが、現在の利用者の権限または対象条件では参照できません。会話添付を求めず、必要に応じて会社管理者へ利用範囲を確認してください。'
      : '参照可能な会社ナレッジはありますが、この質問に一致する根拠を検索結果から確認できませんでした。資料の存在や内容を推測しないでください。';
  return [basicsBlock, `${buildCompanyKnowledgeContextBlock([])}\n検索状態: ${guidance}`, memberHint].filter(Boolean).join('\n\n');
}

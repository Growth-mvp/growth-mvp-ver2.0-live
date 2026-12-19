import { retrieveGrowthKnowledge } from '@/lib/rag/retriever';
import type { RagChunk, RagHit } from '@/lib/rag/types';
import type { CompanyKnowledgeKind, CompanyKnowledgeRow } from './schema';

export type CompanyKnowledgeScope = {
  companyId: string;
  userId: string;
  memberRole: 'admin' | 'manager' | 'member';
  jobTitle: string | null;
  gradeLabel: string | null;
};

const normalizeTarget = (value: string | null | undefined) => (value ?? '').normalize('NFKC').trim().toLocaleLowerCase('ja-JP');
const todayOf = (now: Date) => now.toISOString().slice(0, 10);

function appliesToMember(row: CompanyKnowledgeRow, scope: CompanyKnowledgeScope): boolean {
  if (!row.audience_roles.includes(scope.memberRole)) return false;
  if (row.target_job_titles.length > 0) {
    const jobTitle = normalizeTarget(scope.jobTitle);
    if (!jobTitle || !row.target_job_titles.some((title) => normalizeTarget(title) === jobTitle)) return false;
  }
  if (row.target_grades.length > 0) {
    const grade = normalizeTarget(scope.gradeLabel);
    if (!grade || !row.target_grades.some((item) => normalizeTarget(item) === grade)) return false;
  }
  return true;
}

/** Run every authorization, applicability and expiry check before building the lexical search index. */
export function eligibleCompanyKnowledge(
  rows: readonly CompanyKnowledgeRow[],
  scope: CompanyKnowledgeScope,
  now = new Date(),
): CompanyKnowledgeRow[] {
  const today = todayOf(now);
  const eligible = rows.filter((row) =>
    row.company_id === scope.companyId &&
    row.approval_status === 'approved' &&
    row.approved_at !== null &&
    row.revoked_at === null &&
    row.effective_from <= today &&
    (row.effective_until === null || row.effective_until >= today) &&
    Date.parse(row.expires_at) > now.getTime() &&
    appliesToMember(row, scope),
  );

  // Only the newest applicable version of a topic is put into the index.
  const newestByTopic = new Map<string, CompanyKnowledgeRow>();
  for (const row of eligible) {
    const current = newestByTopic.get(row.topic_key);
    if (!current || row.version_no > current.version_no || (row.version_no === current.version_no && row.effective_from > current.effective_from)) {
      newestByTopic.set(row.topic_key, row);
    }
  }
  return [...newestByTopic.values()];
}

function sourceDate(row: CompanyKnowledgeRow): string {
  if (row.kind === 'survey_summary' || row.kind === 'organization_assessment_summary') {
    return `${row.survey_period_from ?? '時期未確認'}${row.survey_period_until ? `〜${row.survey_period_until}` : ''}`;
  }
  return `${row.effective_from}${row.effective_until ? `〜${row.effective_until}` : '以降'}`;
}

function kindLabel(kind: CompanyKnowledgeKind): string {
  switch (kind) {
    case 'official_policy': return '会社の正式方針';
    case 'evaluation_criteria': return '人事評価基準';
    case 'survey_summary': return '社員アンケートの承認済み集計';
    case 'organization_assessment_summary': return '組織アセスメントの承認済み集計';
  }
}

function toChunk(row: CompanyKnowledgeRow): RagChunk {
  const title = `${kindLabel(row.kind)}：${row.title}（v${row.version_no}）`;
  const survey = row.kind === 'survey_summary' || row.kind === 'organization_assessment_summary';
  const lines = [
    `分類: ${kindLabel(row.kind)}`,
    `名称: ${row.title}`,
    `出所: ${row.source_label}`,
    `時期: ${sourceDate(row)}`,
    `制度・記録版: ${row.version_no}`,
    `適用対象: ${[...row.target_job_titles, ...row.target_grades.map((g) => `等級${g}`)].join('・') || '限定指定なし'}`,
    ...(survey ? [
      `調査名: ${row.survey_name}`,
      `対象: ${row.target_population}`,
      `母数: ${row.population_count}、回答数: ${row.response_count}`,
      `利用範囲: ${row.usage_scope}`,
      `設問: ${(row.survey_questions ?? []).join(' / ')}`,
    ] : []),
    `承認済み要約: ${row.summary}`,
  ];
  return {
    docId: `company:${row.kind}:${row.id}`,
    title,
    chunkId: row.id,
    content: lines.join('\n'),
    tokensApprox: Math.ceil(lines.join('\n').length / 3.5),
    headings: [kindLabel(row.kind), row.title],
  };
}

export function searchEligibleCompanyKnowledge(
  query: string,
  rows: readonly CompanyKnowledgeRow[],
  scope: CompanyKnowledgeScope,
  topK = 4,
  now = new Date(),
): { eligibleRows: CompanyKnowledgeRow[]; hits: RagHit[] } {
  const eligibleRows = eligibleCompanyKnowledge(rows, scope, now);
  const chunks = eligibleRows.map(toChunk);
  const result = retrieveGrowthKnowledge(query, { docs: [], chunks, loadedAt: now.getTime() }, topK);
  return { eligibleRows, hits: result.hits };
}

const NO_MATCH_GUIDANCE =
  '会社固有の方針・評価基準・調査結果は、現在の利用者に適用される承認済み情報だけを根拠にしてください。検索結果に根拠がない場合や対象・時期が一致しない場合は、会社の正式情報として断定せず、未確認であることを伝えてください。個人の査定結果・給与情報・回答原文・回答者名簿は参照対象外です。';

/** Formats distinct source classes with title, source, version and time for model citations. */
export function buildCompanyKnowledgeContextBlock(hits: readonly RagHit[]): string {
  if (hits.length === 0) return `【会社固有情報の回答ルール】\n${NO_MATCH_GUIDANCE}`;
  const groups = new Map<string, string[]>();
  for (const hit of hits) {
    const lines = hit.chunk.content.split('\n');
    const category = lines.find((line) => line.startsWith('分類: '))?.slice(4) ?? '会社の承認済み情報';
    const bucket = groups.get(category) ?? [];
    bucket.push(`- ${hit.chunk.title}（関連度 ${Math.round(hit.score * 100)}%）\n  ${lines.filter((line) => !line.startsWith('分類: ')).join('\n  ')}`);
    groups.set(category, bucket);
  }
  const sections = [...groups.entries()].map(([category, items]) => `【${category}】\n${items.join('\n')}`);
  return `【会社固有情報（検索結果）】\n${sections.join('\n\n')}\n\n【会社固有情報の回答ルール】\n${NO_MATCH_GUIDANCE}\n出所と時期を添えて、正式方針・人事評価基準・調査集計を混同せずに回答してください。複数の版や調査時期が異なるときは差を明示してください。`;
}

export function isCompanyKnowledgeQuery(query: string): boolean {
  return /人事|評価|等級|職種|会社方針|正式方針|社内規程|就業規則|社内ルール|アンケート|意識調査|組織アセスメント|組織診断|組織評価|働きがい|職場環境|在宅勤務|在宅ワーク|リモートワーク|有休|有給|年休|休暇|休日|残業|フレックス|勤務時間|就業|社内ルール|社内制度|規程|規則|方針|制度/u.test(query);
}

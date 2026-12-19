import type { RagChunk } from '@/lib/rag/types';
import { companyKnowledgeSearchTokens, rankCompanyChunkCandidates } from './retriever';

describe('company knowledge lexical retrieval scale evaluation (fictional data)', () => {
  it('retrieves relevant chunks among 100 documents / 1,000 chunks within latency and context budgets', () => {
    const targets = [
      { id: 'doc-003', query: '在宅勤務は何日まで利用できますか', content: '在宅勤務の規程では週2日まで利用できます。' },
      { id: 'doc-017', query: '評価基準では新規事業への挑戦をどう評価しますか', content: '人事評価基準は新規事業への挑戦と検証の質を評価します。' },
      { id: 'doc-060', query: '社員アンケートの部門間連携の集計結果', content: '社員アンケート集計では部門間連携が改善課題として挙がりました。' },
      { id: 'doc-072', query: '有休の申請手続き', content: '有休の申請手続きは就業規則に従います。' },
    ];
    const chunks: RagChunk[] = Array.from({ length: 100 }, (_document, docIndex) => {
      const id = `doc-${String(docIndex).padStart(3, '0')}`;
      return Array.from({ length: 10 }, (_chunk, chunkIndex) => ({
        docId: `company:${id}`, title: `架空会社資料${docIndex}・区分${chunkIndex}`,
        chunkId: `${id}-chunk-${chunkIndex}`,
        content: docIndex === 3 && chunkIndex === 6 ? targets[0].content
          : docIndex === 17 && chunkIndex === 2 ? targets[1].content
            : docIndex === 60 && chunkIndex === 5 ? targets[2].content
              : docIndex === 72 && chunkIndex === 7 ? targets[3].content
                : `架空の一般業務資料 ${docIndex} 内容区分 ${chunkIndex} 計画実行について記録します。`,
        tokensApprox: 80, headings: [`区分${chunkIndex}`],
      }));
    }).flat();
    const start = performance.now();
    const results = targets.map((target) => {
      const tokens = companyKnowledgeSearchTokens(target.query);
      const candidates = chunks.map((chunk) => ({
        chunk,
        matchScore: tokens.filter((token) => `${chunk.title} ${chunk.content}`.toLocaleLowerCase('ja-JP').includes(token)).length,
      })).filter((candidate) => candidate.matchScore > 0);
      return rankCompanyChunkCandidates(target.query, candidates, 4);
    });
    const elapsedMs = performance.now() - start;
    const recallAt4 = results.filter((result, index) => result.some((hit) => hit.chunk.chunkId.startsWith(targets[index].id))).length;
    const top1 = results.filter((result, index) => result[0]?.chunk.chunkId.startsWith(targets[index].id)).length;
    const contextTokensApprox = Math.max(...results.map((result) => result.reduce((sum, hit) => sum + hit.chunk.tokensApprox, 0)));
    expect(chunks).toHaveLength(1000);
    expect({ recallAt4, top1 }).toEqual({ recallAt4: 4, top1: 4 });
    expect(contextTokensApprox).toBeLessThanOrEqual(320);
    expect(elapsedMs).toBeLessThan(2000);
  });
});

import { discussedCandidatesBlock, discussedCandidatesOf, extractDiscussedTarget } from './discussedTarget';

const candidates = discussedCandidatesOf([
  { departmentName: '商業その他施設事業部', projectId: 'proj-own', title: '商業施設のテナント誘致' },
  { departmentName: 'チェーンストア事業', projectId: 'proj-chain', title: '外食チェーン 既存店売上改善' },
]);

describe('回答が扱った計画の印', () => {
  it('候補には番号を付け、戦略の計画IDは本文に出さない', () => {
    const block = discussedCandidatesBlock(candidates);
    expect(block).toContain('p1：商業施設のテナント誘致（商業その他施設事業部）');
    expect(block).toContain('p2：外食チェーン 既存店売上改善');
    expect(block).not.toContain('proj-own');
    expect(block).toContain('利用者には表示されない');
  });

  it('印が1つの候補を指せば、その計画を返し、本文からは印を外す', () => {
    const r = extractDiscussedTarget('テナント誘致の話です。\n\n[対象: p1]', candidates);
    expect(r.content).toBe('テナント誘致の話です。');
    expect(r.target).toEqual({ projectId: 'proj-own', title: '商業施設のテナント誘致', departmentName: '商業その他施設事業部' });
  });

  it('同じ番号が2回あっても1つの計画として扱う', () => {
    expect(extractDiscussedTarget('[対象: p2] 話。[対象:p2]', candidates).target?.projectId).toBe('proj-chain');
  });

  it('印が複数の計画を指すときは、対象を決めない（本文の印は外す）', () => {
    const r = extractDiscussedTarget('両方の話です。[対象: p1] [対象: p2]', candidates);
    expect(r.target).toBeNull();
    expect(r.content).toBe('両方の話です。');
  });

  it('印が無い、または候補に無い番号は対象にしない', () => {
    expect(extractDiscussedTarget('計画の話ではありません。', candidates).target).toBeNull();
    expect(extractDiscussedTarget('[対象: p9]', candidates).target).toBeNull();
  });

  it('候補が無ければブロックは付けない', () => {
    expect(discussedCandidatesBlock([])).toBe('');
  });
});

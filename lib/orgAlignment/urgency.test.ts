import { resolveUrgency, URGENCY_LEVEL_LABEL } from '@/lib/orgAlignment/urgency';

const QUALITY_EXAMPLE =
  '出荷前の製品を確認したところ、検査記録には「基準内」と記載されていた。一方、現物には基準を外れているように見える箇所があった。自分では判断できず、出荷前に確認が必要だと感じている。';
const PRIORITY_EXAMPLE =
  '会議で新しい施策の優先順位が急に変わった。事前の相談がなく、自分の担当の進め方を見直す必要が出てきた。理由をもう一度聞きたい。';

describe('緊急性の目安（入力からの下限判定と案内）', () => {
  it('品質懸念の例は、今も続く・出荷前の段階を含むため「すぐに確認・連絡」になる', () => {
    const u = resolveUrgency(undefined, QUALITY_EXAMPLE);
    expect(u.level).toBe('immediate');
    expect(u.category).toBe('quality');
    expect(u.basis).toContain('出荷前');
    expect(u.basis).toContain('確認が必要な可能性');
  });

  it('品質懸念の例で、AIが routine と返しても下限で immediate に引き上げる', () => {
    const u = resolveUrgency({ level: 'routine', category: 'none', basis: '' }, QUALITY_EXAMPLE);
    expect(u.level).toBe('immediate');
  });

  it('品質懸念の例の案内は、社内の具体的な部署名を創作せず、直接の対決を促さない', () => {
    const u = resolveUrgency(undefined, QUALITY_EXAMPLE);
    expect(u.guidance).toContain('社内規程で定められた品質の窓口');
    expect(u.guidance).toContain('保留');
    expect(u.guidance).toContain('直接問いただすことは避けて');
    expect(u.guidance).not.toMatch(/品質保証部|品質管理部|担当者名/);
  });

  it('優先順位のずれの例は、緊急性の手がかりがなく routine（通常のすり合わせ）になる', () => {
    const u = resolveUrgency({ level: 'routine', category: 'none', basis: '優先順位の変更に関する意見の違い' }, PRIORITY_EXAMPLE);
    expect(u.level).toBe('routine');
    expect(u.category).toBe('none');
    expect(u.basis).toBe('優先順位の変更に関する意見の違い');
    expect(u.guidance).toContain('判断基準・役割・優先順位のずれ');
  });

  it('リスク語はあるが今も続く手がかりがない場合は「早めに確認」になる', () => {
    const u = resolveUrgency(undefined, '昨年、取引先との間で事故のような行き違いがあったと聞いた。経緯を知りたい。');
    expect(u.level).toBe('early');
    expect(u.category).toBe('safety');
    expect(u.guidance).toContain('早めに相談');
  });

  it('AIが immediate と返した場合は、入力に手がかりがなくても immediate を残す（下限より高い判定は採る）', () => {
    const u = resolveUrgency({ level: 'immediate', category: 'compliance', basis: '入力の記述に基づく' }, PRIORITY_EXAMPLE);
    expect(u.level).toBe('immediate');
    expect(u.category).toBe('compliance');
  });

  it('不正・不明な AI 出力は routine として扱い、画面を壊さない', () => {
    expect(resolveUrgency('broken', PRIORITY_EXAMPLE).level).toBe('routine');
    expect(resolveUrgency({ level: 'critical', category: 'unknown' }, PRIORITY_EXAMPLE).level).toBe('routine');
  });

  it('不正や法令違反を認定する表現を使わない（判定は目安として表示する）', () => {
    const u = resolveUrgency(undefined, QUALITY_EXAMPLE);
    expect(`${u.basis}${u.guidance}`).not.toMatch(/不正です|違反です|違法です|認定/);
    expect(URGENCY_LEVEL_LABEL.immediate).toBe('すぐに確認・連絡');
    expect(URGENCY_LEVEL_LABEL.early).toBe('早めに確認');
    expect(URGENCY_LEVEL_LABEL.routine).toBe('通常のすり合わせ');
  });
});

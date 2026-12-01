import type { CompanionAction } from './companionEngine';
import { pickCompanionCard } from './companionCardPriority';

const card = (key: string): CompanionAction => ({
  kind: 'progress', key, title: key, message: '', href: '', linkLabel: '', canEdit: true, steps: [],
});

describe('案内カードの表示（優先順位は1枚だけ決める）', () => {
  it('重大な経営リスクを、節目の助言と進行より優先する', () => {
    const picked = pickCompanionCard({ risk: { card: card('RISK:a'), serious: true }, advice: card('ADVICE'), progress: card('P') });
    expect(picked?.key).toBe('RISK:a');
  });

  it('重大でない点検は、節目の助言の後・進行より前に出る', () => {
    expect(pickCompanionCard({ risk: { card: card('RISK:a'), serious: false }, advice: card('ADVICE'), progress: card('P') })?.key).toBe('ADVICE');
    expect(pickCompanionCard({ risk: { card: card('RISK:a'), serious: false }, advice: null, progress: card('P') })?.key).toBe('RISK:a');
  });

  it('助言が無ければ進行を出し、何も無ければ何も出さない', () => {
    expect(pickCompanionCard({ risk: null, advice: null, progress: card('P') })?.key).toBe('P');
    expect(pickCompanionCard({ risk: null, advice: null, progress: null })).toBeNull();
  });

  it('後から届いた助言が、表示中の重大なリスクを上書きしない', () => {
    const before = pickCompanionCard({ risk: { card: card('RISK:a'), serious: true }, advice: null, progress: null });
    const after = pickCompanionCard({ risk: { card: card('RISK:a'), serious: true }, advice: card('ADVICE'), progress: null });
    expect(before?.key).toBe('RISK:a');
    expect(after?.key).toBe('RISK:a');
  });
});

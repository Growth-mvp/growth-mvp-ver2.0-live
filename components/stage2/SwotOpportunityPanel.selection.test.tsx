/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { SwotOpportunityPanel, type SwotOpportunityPanelProps } from './SwotOpportunityPanel';
import { buildCandidatePool, candidateIdOf, emptySelection, selectCandidate } from '@/lib/swot/candidatePool';

const TEXT = '新しい地域の機会が広がる可能性がある。';
const now = '2026-10-31T00:00:00.000Z';

function suggestionsWith(selected: boolean) {
  const insights = { opportunity: [{ text: TEXT, basis: 'hypothesis' as const, evidence: '', sourceIndex: null, group: 'new_region', viewpoint: 'world_change' }], threat: [] };
  const candidatePool = buildCandidatePool({ opportunity: [TEXT], threat: [], insights, sources: [] } as never);
  let selection = emptySelection();
  if (selected) {
    const c = candidatePool.candidates.find((x) => x.text === TEXT)!;
    selection = selectCandidate(selection, c, now);
  }
  return { opportunity: [TEXT], threat: [], sources: [], candidatePool, selection };
}

function setup(overrides: Partial<SwotOpportunityPanelProps> & { selected: boolean }) {
  const { selected, ...rest } = overrides;
  const props: SwotOpportunityPanelProps = {
    suggestions: suggestionsWith(selected),
    locked: false,
    extending: false,
    extendMessage: null,
    extendError: null,
    onExtend: () => undefined,
    onAdd: jest.fn(),
    onRemove: jest.fn(),
    onEdit: () => undefined,
    ...rest,
  };
  render(<SwotOpportunityPanel {...props} />);
  return props;
}

describe('SWOT画面の機会の選択（チェックボックス）', () => {
  it('未選択の候補をオンにすると、その候補のIDで追加を要求する', () => {
    const props = setup({ selected: false });
    fireEvent.click(screen.getByRole('checkbox', { name: TEXT }));
    expect(props.onAdd).toHaveBeenCalledWith(candidateIdOf('opportunity', TEXT));
    expect(props.onRemove).not.toHaveBeenCalled();
  });

  it('選択済みの候補をオフにすると、その候補のIDで外すことを要求する', () => {
    const props = setup({ selected: true });
    const box = screen.getByRole('checkbox', { name: TEXT }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    expect(props.onRemove).toHaveBeenCalledWith(candidateIdOf('opportunity', TEXT));
    expect(props.onAdd).not.toHaveBeenCalled();
  });

  it('閲覧のみの場合は、チェックボックスを押しても追加も外しも要求しない', () => {
    const props = setup({ selected: false, locked: true });
    const box = screen.getByRole('checkbox', { name: TEXT }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    fireEvent.click(box);
    expect(props.onAdd).not.toHaveBeenCalled();
    expect(props.onRemove).not.toHaveBeenCalled();
  });
});

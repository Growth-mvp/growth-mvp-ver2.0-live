jest.mock('@/store/strategyStore', () => ({
  useStrategyStore: { getState: jest.fn() },
}));
jest.mock('@/utils/stageSnapshot', () => ({
  loadStage1SnapshotFromLocalStorage: jest.fn(),
  loadStage2SnapshotFromLocalStorage: jest.fn(),
  clearStage1Snapshot: jest.fn(),
  clearStage2Snapshot: jest.fn(),
}));
jest.mock('@/utils/supabase/strategy', () => ({ getFullStrategyDataByCompany: jest.fn() }));
jest.mock('@/utils/supabase/normalize', () => ({ normalizeStrategyData: (value: unknown) => value }));

import { useStrategyStore } from '@/store/strategyStore';
import {
  clearStage2Snapshot,
  loadStage2SnapshotFromLocalStorage,
} from '@/utils/stageSnapshot';
import { getFullStrategyDataByCompany } from '@/utils/supabase/strategy';
import { restoreWithAudit } from './restoreWithAudit';

const emptyStore = { strategyId: null, revision: 0, thought: '', mission: '', vision: '', value: '' };

describe('restoreWithAudit acceptance evidence', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    (useStrategyStore.getState as jest.Mock).mockReturnValue(emptyStore);
    (loadStage2SnapshotFromLocalStorage as jest.Mock).mockReturnValue(null);
    (getFullStrategyDataByCompany as jest.Mock).mockResolvedValue({ data: null, error: null });
  });

  afterEach(() => jest.restoreAllMocks());

  it('does not inspect or clear a snapshot before the authenticated company scope is known', async () => {
    const decision = await restoreWithAudit('stage2', null);

    expect(decision.sourceUsed).toBe('none');
    expect(decision.reason).toBe('companyId_not_ready');
    expect(loadStage2SnapshotFromLocalStorage).not.toHaveBeenCalled();
    expect(clearStage2Snapshot).not.toHaveBeenCalled();
    expect(getFullStrategyDataByCompany).not.toHaveBeenCalled();
  });

  it('clears a Stage 2 snapshot belonging to another company and does not hydrate it', async () => {
    (loadStage2SnapshotFromLocalStorage as jest.Mock).mockReturnValue({
      companyId: 'company-b',
      state: { id: 'strategy-b', mission: 'private snapshot' },
    });

    const decision = await restoreWithAudit('stage2', 'company-a');

    expect(decision.sourceUsed).toBe('none');
    expect(decision.reason).toBe('snapshot_company_mismatch');
    expect(decision.didClearSnapshot).toBe(true);
    expect(clearStage2Snapshot).toHaveBeenCalledTimes(1);
    expect(getFullStrategyDataByCompany).not.toHaveBeenCalled();
  });

  it('prefers committed company data and returns the same strategy id and revision for hydration', async () => {
    const committed = {
      id: 'strategy-a',
      companyId: 'company-a',
      revision: 17,
      mission: 'committed mission',
      departments: [],
      stage4Plans: [],
    };
    (loadStage2SnapshotFromLocalStorage as jest.Mock).mockReturnValue({
      companyId: 'company-a',
      state: { id: 'strategy-a', mission: 'stale local copy' },
    });
    (getFullStrategyDataByCompany as jest.Mock).mockResolvedValue({ data: committed, error: null });

    const decision = await restoreWithAudit('stage2', 'company-a');

    expect(decision.sourceUsed).toBe('db');
    expect(decision.strategyId).toBe('strategy-a');
    expect(decision.revision).toBe(17);
    expect(decision.hydratedState).toMatchObject({
      strategyId: 'strategy-a',
      revision: 17,
      mission: 'committed mission',
    });
    expect(decision.didClearSnapshot).toBe(false);
    expect(decision.dbData).toBe(committed);
  });
});

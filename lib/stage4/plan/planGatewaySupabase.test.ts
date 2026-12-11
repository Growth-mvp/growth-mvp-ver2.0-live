import type { SupabaseClient } from '@supabase/supabase-js';

import { createSupabasePlanGateway } from './planGatewaySupabase';
import { signPreview } from './previewToken';

const KEY = { companyId: 'company-a', strategyId: 'strategy-a', projectId: 'project-a' };
const USER = 'user-a';
const SECRET = 'test-preview-secret';

describe('Supabase PlanGateway draft replacement boundary', () => {
  it('uses the dedicated privileged RPC client and forwards the server-authenticated actor', async () => {
    const userRpc = jest.fn();
    const privilegedRpc = jest.fn().mockResolvedValue({
      data: {
        status: 'REPLACED',
        row: {
          company_id: KEY.companyId,
          strategy_id: KEY.strategyId,
          project_id: KEY.projectId,
          version: 5,
          ai_draft: { plan: { goal: 'new' } },
          user_edits: {},
          adopted: false,
          updated_at: '2026-12-11T00:00:00.000Z',
          updated_by: USER,
          status: 'DRAFT',
          adoption: null,
          start_info: null,
          regulatory: {},
        },
      },
      error: null,
    });
    const userClient = { rpc: userRpc } as unknown as SupabaseClient;
    const privilegedClient = { rpc: privilegedRpc } as unknown as SupabaseClient;
    const draft = { plan: { goal: 'new' } };
    const previewToken = signPreview(SECRET, KEY, draft, 4, Date.now());
    const gateway = createSupabasePlanGateway(userClient, privilegedClient, SECRET);

    const result = await gateway.replaceDraft(KEY, 4, {
      aiDraft: draft,
      userEdits: {},
    }, USER, previewToken);

    expect(result).toMatchObject({ ok: true, value: { status: 'REPLACED', record: { updatedBy: USER, version: 5 } } });
    expect(userRpc).not.toHaveBeenCalled();
    expect(privilegedRpc).toHaveBeenCalledWith('stage4_use_draft_verified', {
      p_company_id: KEY.companyId,
      p_strategy_id: KEY.strategyId,
      p_project_id: KEY.projectId,
      p_expected_version: 4,
      p_actor_user_id: USER,
      p_ai_draft: { plan: { goal: 'new' } },
      p_user_edits: {},
    });
  });

  it('does not call the service RPC for a missing, altered, or expired preview signature', async () => {
    const userClient = { rpc: jest.fn() } as unknown as SupabaseClient;
    const privilegedRpc = jest.fn();
    const gateway = createSupabasePlanGateway(userClient, { rpc: privilegedRpc } as unknown as SupabaseClient, SECRET);
    const draft = { plan: { goal: 'new' } };
    const valid = signPreview(SECRET, KEY, draft, 4, Date.now() - 31 * 60 * 1000);

    const wrongVersion = signPreview(SECRET, KEY, draft, 3, Date.now());
    for (const token of ['', `${valid}tampered`, valid, wrongVersion]) {
      const result = await gateway.replaceDraft(KEY, 4, { aiDraft: draft, userEdits: {} }, USER, token);
      expect(result).toEqual({ ok: false, code: 'FORBIDDEN' });
    }
    expect(privilegedRpc).not.toHaveBeenCalled();
  });
});

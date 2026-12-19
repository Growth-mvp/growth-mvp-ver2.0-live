import { loadConsentedOrgKnowledgeContext } from './consentedKnowledgeServer';

const COMPANY = 'a0000000-0000-4000-8000-000000000001';
const VIEWER = 'viewer-a';
const ROW = {
  id: 'shared-a', company_id: COMPANY, owner_user_id: 'author-a', source_case_id: 'private-case-a',
  title: '納期判断の連携', summary: '顧客対応の迅速さと能力確認の両立についての意見',
  structured_content: { employeeVoice: '迅速な顧客対応を大切にしたい' }, content_version: 1,
  confirmed_content: '納期判断の連携\n社員の声', purpose: 'org_change_consultation', audience_roles: ['member'],
  expires_at: '2027-01-01T00:00:00.000Z', share_consent_at: '2026-12-01T00:00:00.000Z',
  ai_reuse_consent_at: '2026-12-01T00:00:00.000Z', approval_status: 'approved',
  created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
  approved_by: 'admin-a', approved_at: '2026-12-02T00:00:00.000Z', revoked_by: null, revoked_at: null,
};

function queryAdmin(data: unknown[]) {
  const calls: Array<[string, ...unknown[]]> = [];
  const builder: Record<string, any> = {};
  for (const method of ['select', 'eq', 'neq', 'not', 'is', 'gt', 'contains']) {
    builder[method] = (...args: unknown[]) => { calls.push([method, ...args]); return builder; };
  }
  builder.limit = async (...args: unknown[]) => { calls.push(['limit', ...args]); return { data, error: null }; };
  return { admin: { from: jest.fn(() => builder) }, calls };
}

describe('fresh company and role scoped consented RAG retrieval', () => {
  it('filters owner, company, consent, approval, revocation, expiry, and audience before ranking', async () => {
    const { admin, calls } = queryAdmin([ROW]);
    const context = await loadConsentedOrgKnowledgeContext(admin as never, {
      companyId: COMPANY, userId: VIEWER, memberRole: 'member',
      question: '組織の納期判断と連携を改善したい', consultationQuery: '納期判断と連携',
      now: new Date('2026-12-18T00:00:00.000Z'),
    });
    expect(admin.from).toHaveBeenCalledWith('org_alignment_consented_ai_knowledge');
    expect(calls).toEqual(expect.arrayContaining([
      ['eq', 'company_id', COMPANY], ['neq', 'owner_user_id', VIEWER],
      ['eq', 'approval_status', 'approved'], ['not', 'share_consent_at', 'is', null],
      ['not', 'ai_reuse_consent_at', 'is', null], ['is', 'revoked_at', null],
      ['gt', 'expires_at', '2026-12-18T00:00:00.000Z'], ['contains', 'audience_roles', ['member']],
    ]));
    expect(context).toContain('社員の意見');
    expect(context).not.toContain('author-a');
    expect(context).not.toContain('private-case-a');
  });

  it('does not query the consent table for an unrelated question', async () => {
    const { admin } = queryAdmin([ROW]);
    const context = await loadConsentedOrgKnowledgeContext(admin as never, {
      companyId: COMPANY, userId: VIEWER, memberRole: 'member',
      question: '四半期決算の表を作って', consultationQuery: '四半期決算の表を作って',
    });
    expect(context).toBe('');
    expect(admin.from).not.toHaveBeenCalled();
  });
});

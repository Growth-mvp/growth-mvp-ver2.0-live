import { PATCH } from './route';

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMPANY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ENTRY_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const mockUpdate = jest.fn();
const mockMaybeSingle = jest.fn();
const mockEq = jest.fn();
const mockSelect = jest.fn();
const mockFrom = jest.fn();

jest.mock('@/lib/companyKnowledge/adminAuth', () => ({
  authorizeCompanyKnowledgeAdmin: async () => ({
    admin: { from: mockFrom }, userId: USER_ID, companyId: COMPANY_ID,
  }),
  knowledgeJson: (body: object, status = 200) => Response.json(body, { status }),
}));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: jest.fn() }));

function request(body: unknown) {
  return new Request(`http://localhost/api/org-alignment/admin/consented-knowledge/${ENTRY_ID}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }) as unknown as import('next/server').NextRequest;
}

describe('admin review of consented organization knowledge', () => {
  beforeEach(() => {
    mockUpdate.mockReset(); mockMaybeSingle.mockReset(); mockEq.mockReset(); mockSelect.mockReset(); mockFrom.mockReset();
    const query = { maybeSingle: mockMaybeSingle, eq: mockEq, is: mockEq, select: mockSelect };
    mockFrom.mockReturnValue({ select: mockSelect, update: mockUpdate });
    mockUpdate.mockReturnValue(query);
    mockSelect.mockReturnValue(query);
    mockEq.mockReturnValue(query);
    mockMaybeSingle.mockResolvedValue({ data: {
      id: ENTRY_ID, content_version: 4, approval_status: 'pending_review', share_consent_at: '2026-12-18T10:00:00.000Z',
      ai_reuse_consent_at: '2026-12-18T10:00:00.000Z', expires_at: '2027-03-18T23:59:59.000Z', revoked_at: null,
    }, error: null });
  });

  it('does not approve unless all required moderation checks were affirmatively completed', async () => {
    const response = await PATCH(request({
      companyId: COMPANY_ID, action: 'approve', contentVersion: 4, reviewedAiReuseConsentAt: '2026-12-18T10:00:00.000Z',
      reviewChecklist: { noPersonalIdentifiers: true, noThirdPartySensitive: true, noAbuse: true, appropriateUse: true },
    }), { params: Promise.resolve({ id: ENTRY_ID }) }) as Response;
    expect(response.status).toBe(400);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('rejects a stale version before an approval update', async () => {
    const response = await PATCH(request({ companyId: COMPANY_ID, action: 'approve', contentVersion: 3, reviewedAiReuseConsentAt: '2026-12-18T10:00:00.000Z',
      reviewChecklist: { noPersonalIdentifiers: true, noThirdPartySensitive: true, noAbuse: true, appropriateUse: true, factsAndHypothesesSeparated: true },
    }), { params: Promise.resolve({ id: ENTRY_ID }) }) as Response;
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'review_changed_reload' });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('does not approve when consent is withdrawn after the read and asks the reviewer to reload', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: {
      id: ENTRY_ID, content_version: 4, approval_status: 'pending_review', share_consent_at: '2026-12-18T10:00:00.000Z',
      ai_reuse_consent_at: '2026-12-18T10:00:00.000Z', expires_at: '2027-03-18T23:59:59.000Z', revoked_at: null,
    }, error: null }).mockResolvedValueOnce({ data: null, error: null });
    const response = await PATCH(request({ companyId: COMPANY_ID, action: 'approve', contentVersion: 4, reviewedAiReuseConsentAt: '2026-12-18T10:00:00.000Z',
      reviewChecklist: { noPersonalIdentifiers: true, noThirdPartySensitive: true, noAbuse: true, appropriateUse: true, factsAndHypothesesSeparated: true },
    }), { params: Promise.resolve({ id: ENTRY_ID }) }) as Response;
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'review_changed_reload' });
    expect(mockEq).toHaveBeenCalledWith('content_version', 4);
    expect(mockEq).toHaveBeenCalledWith('ai_reuse_consent_at', '2026-12-18T10:00:00.000Z');
  });

  it('detects consent withdrawal before the request reads the row and requires review reload', async () => {
    mockMaybeSingle.mockResolvedValueOnce({ data: {
      id: ENTRY_ID, content_version: 4, approval_status: 'pending_review', share_consent_at: '2026-12-18T10:00:00.000Z',
      ai_reuse_consent_at: null, expires_at: '2027-03-18T23:59:59.000Z', revoked_at: null,
    }, error: null });
    const response = await PATCH(request({ companyId: COMPANY_ID, action: 'approve', contentVersion: 4,
      reviewedAiReuseConsentAt: '2026-12-18T10:00:00.000Z',
      reviewChecklist: { noPersonalIdentifiers: true, noThirdPartySensitive: true, noAbuse: true, appropriateUse: true, factsAndHypothesesSeparated: true },
    }), { params: Promise.resolve({ id: ENTRY_ID }) }) as Response;
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'review_changed_reload' });
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

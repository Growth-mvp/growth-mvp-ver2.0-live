import { POST } from './route';

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMPANY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CASE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ENTRY_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const mockFrom = jest.fn();
const mockInsert = jest.fn();
const mockAudit = jest.fn();
let ownedCase = true;
let duplicate = false;

jest.mock('@/lib/orgAlignment/consentedKnowledgeAuth', () => ({
  authorizeOrgKnowledgeOwner: async () => ({ admin: { from: mockFrom }, userId: USER_ID, companyId: COMPANY_ID }),
  orgKnowledgeJson: (body: object, status = 200) => Response.json(body, { status }),
}));
jest.mock('@/lib/server/auditLog', () => ({ logAuditEvent: (...args: unknown[]) => mockAudit(...args) }));

function request(aiReuseConsent = true) {
  return new Request('http://localhost/api/org-alignment/consented-knowledge', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      companyId: COMPANY_ID, sourceCaseId: CASE_ID, title: '納期判断の連携', summary: '判断基準の違いを確認する',
      structuredContent: { employeeVoice: '生産能力の確認を重視する意見', reportedEvents: '能力確認の前に期限が決まったとの本人報告',
        differentCriteria: '顧客対応の速度と生産安定性の優先基準の違い', counterpartyHypothesis: '納期調整を急ぐ事情がある可能性という仮説' },
      contentVersion: 1, audienceRoles: ['member'], expiresAt: new Date(Date.now() + 90 * 86400000).toISOString(),
      shareConsent: true, aiReuseConsent,
    }),
  }) as unknown as import('next/server').NextRequest;
}

describe('POST /api/org-alignment/consented-knowledge', () => {
  beforeEach(() => {
    ownedCase = true; duplicate = false; mockInsert.mockReset(); mockAudit.mockReset(); mockFrom.mockReset();
    mockFrom.mockImplementation((table: string) => {
      if (table === 'org_alignment_cases' || table === 'org_alignment_case_owners') {
        const query: Record<string, any> = {};
        query.select = () => query;
        query.eq = () => query;
        query.maybeSingle = async () => table === 'org_alignment_cases'
          ? { data: ownedCase ? { id: CASE_ID, status: 'generated', visibility_mode: 'private' } : null, error: null }
          : { data: ownedCase ? { case_id: CASE_ID } : null, error: null };
        return query;
      }
      if (table === 'org_alignment_consented_ai_knowledge') {
        const query: Record<string, any> = {};
        query.select = () => query;
        query.eq = () => query;
        query.maybeSingle = async () => ({ data: duplicate ? { id: ENTRY_ID } : null, error: null });
        query.insert = (data: Record<string, unknown>) => { mockInsert(data); return { select: () => ({ single: async () => ({ data: { id: ENTRY_ID, ...data }, error: null }) }) }; };
        return query;
      }
      throw new Error(`unexpected table: ${table}`);
    });
  });

  it('persists only the owner-confirmed structured share after separate consent choices', async () => {
    const response = await POST(request(false)) as Response;
    expect(response.status).toBe(201);
    const persisted = mockInsert.mock.calls[0][0];
    expect(persisted).toMatchObject({ company_id: COMPANY_ID, owner_user_id: USER_ID, source_case_id: CASE_ID,
      share_consent_at: expect.any(String), ai_reuse_consent_at: null, approval_status: 'pending_review', content_version: 1,
      confirmed_content: '納期判断の連携\n判断基準の違いを確認する' });
    expect(persisted.structured_content).toMatchObject({ employeeVoice: '生産能力の確認を重視する意見' });
    expect(mockAudit).toHaveBeenCalled();
  });

  it('does not persist a share from a case that is not owned by the requester', async () => {
    ownedCase = false;
    const response = await POST(request(true)) as Response;
    expect(response.status).toBe(404);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it('prevents duplicate shares for one source case', async () => {
    duplicate = true;
    const response = await POST(request(true)) as Response;
    expect(response.status).toBe(409);
    expect(mockInsert).not.toHaveBeenCalled();
  });
});

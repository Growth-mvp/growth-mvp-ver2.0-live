import { POST } from './route';

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMPANY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const mockRpc = jest.fn();

jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: () => ({ rpc: mockRpc }) }));
jest.mock('@/lib/server/rbacGuard', () => ({ getAuthUserIdFromBearer: async () => USER_ID }));

function request(body: unknown) {
  return new Request('http://localhost/api/org-alignment/drafts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }) as unknown as import('next/server').NextRequest;
}

describe('private org alignment autosave API', () => {
  beforeEach(() => mockRpc.mockReset());

  it('saves the input, AI analysis and agreement draft through the owner-checked private RPC', async () => {
    mockRpc.mockResolvedValue({ data: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', error: null });
    const result = await POST(request({
      companyId: COMPANY_ID, caseId: null,
      intake: { situationText: '納期を決める前に能力を確認したい', myRecognitionText: '安定性を大切にしたい', idealText: '事前確認を行う', expectationText: '関係者で判断基準を揃える', counterpartyType: 'other_department' },
      aiResult: { title: '納期判断のズレ', participantRecognitionHypothesis: '相手は能力確認を重視する可能性', alignmentDraft: { facts: '事実', criteria: '基準', evidence: '根拠', agreement: '合意案' } },
      draft: { facts: '事実', criteria: '双方の基準', evidence: '確認する根拠', agreement: 'すり合わせ文' },
    }));
    expect(result.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('org_alignment_save_private_draft', expect.objectContaining({
      p_actor: USER_ID, p_company: COMPANY_ID,
      p_case: expect.objectContaining({ situationText: '納期を決める前に能力を確認したい' }),
      p_draft: { facts: '事実', criteria: '双方の基準', evidence: '確認する根拠', agreement: 'すり合わせ文' },
    }));
    expect(mockRpc.mock.calls[0][1].p_case.aiResult).not.toHaveProperty('alignmentDraft');
  });
});

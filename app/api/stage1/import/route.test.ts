import { NextRequest } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { assertMinRole, getAuthUserIdFromBearer, requireMembership } from '@/lib/server/rbacGuard';
import { POST } from './route';

jest.mock('@/lib/supabaseAdmin', () => ({ getSupabaseAdmin: jest.fn() }));
jest.mock('@/lib/server/rbacGuard', () => ({
  getAuthUserIdFromBearer: jest.fn(),
  requireMembership: jest.fn(),
  assertMinRole: jest.fn(),
}));

const adminMock = getSupabaseAdmin as jest.Mock;
const userMock = getAuthUserIdFromBearer as jest.Mock;
const membershipMock = requireMembership as jest.Mock;
const roleMock = assertMinRole as jest.Mock;

describe('STAGE1 import diagnostic logging', () => {
  let infoSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
    errorSpy.mockRestore();
    logSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('does not log credentials, filenames, document text, or error details', async () => {
    const privateError = 'PRIVATE_ERROR_DETAIL_8831';
    const privateCookie = 'PRIVATE_COOKIE_197b';
    const privateToken = 'PRIVATE_TOKEN_4c25';
    const privateFileName = 'PRIVATE_FILENAME_ef17.csv';
    const privateDocumentText = 'PRIVATE_DOCUMENT_TEXT_3ab2';

    adminMock.mockImplementationOnce(() => { throw new Error(privateError); });
    const failedResponse = await POST(new NextRequest('http://localhost/api/stage1/import', {
      method: 'POST',
      headers: { cookie: privateCookie, authorization: `Bearer ${privateToken}` },
    }));
    expect(failedResponse.status).toBe(500);
    const failedRecords = JSON.stringify([infoSpy.mock.calls, errorSpy.mock.calls, logSpy.mock.calls, warnSpy.mock.calls]);
    expect(failedRecords).not.toContain(privateError);
    expect(failedRecords).not.toContain(privateCookie);
    expect(failedRecords).not.toContain(privateToken);
    expect(failedRecords).toContain('admin_client');

    infoSpy.mockClear();
    errorSpy.mockClear();
    logSpy.mockClear();
    warnSpy.mockClear();
    adminMock.mockReturnValue({});
    userMock.mockResolvedValue('private-user-id');
    membershipMock.mockResolvedValue({ role: 'manager' });
    roleMock.mockResolvedValue(undefined);
    const fsModule = jest.requireActual<typeof import('fs')>('fs');
    const candidateBuilderModule = jest.requireActual<typeof import('@/utils/stage1/importers/candidateBuilder')>(
      '@/utils/stage1/importers/candidateBuilder',
    );
    const writeFileSpy = jest.spyOn(fsModule, 'writeFileSync');
    const candidateSpy = jest.spyOn(candidateBuilderModule, 'buildCandidatesFromTable').mockReturnValue([
      { kind: 'companyPL', fields: { revenue: 1000 }, confidence: 0.9 },
    ]);

    const formData = new FormData();
    formData.append('files', new Blob([privateDocumentText], { type: 'text/csv' }), privateFileName);
    const successResponse = await POST(new NextRequest('http://localhost/api/stage1/import', {
      method: 'POST',
      headers: { cookie: privateCookie, authorization: `Bearer ${privateToken}` },
      body: formData,
    }));
    expect(successResponse.status).toBe(200);
    expect(candidateSpy).toHaveBeenCalled();
    expect(writeFileSpy).not.toHaveBeenCalled();
    writeFileSpy.mockRestore();
    candidateSpy.mockRestore();

    const records = JSON.stringify([infoSpy.mock.calls, errorSpy.mock.calls, logSpy.mock.calls, warnSpy.mock.calls]);
    for (const privateValue of [privateError, privateCookie, privateToken, privateFileName, privateDocumentText, 'private-user-id']) {
      expect(records).not.toContain(privateValue);
    }
    expect(records).toContain('file_parse');
    expect(records).toContain('resultCode');
  });
});

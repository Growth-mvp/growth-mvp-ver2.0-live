jest.mock('server-only', () => ({}));

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  checkPublicationText,
  companyPublicationIds,
  PublicationPrivacyError,
} from './org-alignment-publication-privacy';

type Result = { data: unknown; error?: unknown };

const poster = {
  id: 'poster-id',
  email: 'poster@example.com',
  user_metadata: { name: '投稿者 太郎' },
};
const requester = {
  id: 'requester-id',
  email: 'requester@example.com',
  user_metadata: { full_name: '依頼者 花子' },
};

function fakeAdmin(
  users: Record<string, { data: { user: unknown } | null; error?: unknown }>,
  tables: Record<string, Result> = {},
) {
  const from = (table: string) => ({
    select: () => {
      const result = Promise.resolve(tables[table] ?? { data: [], error: null });
      return { eq: () => result, in: () => result };
    },
  });
  const getUserById = jest.fn(async (id: string) => users[id] ?? { data: { user: null }, error: null });
  return { admin: { from, auth: { admin: { getUserById } } } as unknown as SupabaseClient, getUserById };
}

const users = {
  'poster-id': { data: { user: poster } },
  'requester-id': { data: { user: requester } },
};

describe('公開前の個人情報照合（checkPublicationText）', () => {
  test('投稿者の氏名を含む本文は拒否する', async () => {
    const { admin } = fakeAdmin(users);
    await expect(checkPublicationText(admin, '投稿者 太郎さんの件で', ['poster-id']))
      .rejects.toBeInstanceOf(PublicationPrivacyError);
  });

  test('依頼者のメールは、全角・大文字でも拒否する', async () => {
    const { admin } = fakeAdmin(users);
    await expect(checkPublicationText(admin, '連絡先はＲＥＱＵＥＳＴＥＲ@example.com', ['requester-id']))
      .rejects.toBeInstanceOf(PublicationPrivacyError);
  });

  test('空白の違う氏名（全角スペース）も拒否する', async () => {
    const { admin } = fakeAdmin(users);
    await expect(checkPublicationText(admin, '依頼者　花子が言った', ['requester-id']))
      .rejects.toBeInstanceOf(PublicationPrivacyError);
  });

  test('本人を特定できる情報がなければ通す', async () => {
    const { admin } = fakeAdmin(users);
    await expect(checkPublicationText(admin, '受付後の処理が部署ごとに異なる', ['poster-id', 'requester-id']))
      .resolves.toBeUndefined();
  });

  test('照合データの取得に失敗したら、個人情報ではない扱いで通さず失敗させる', async () => {
    const { admin } = fakeAdmin({ 'poster-id': { data: null, error: new Error('service error') } });
    const failure = checkPublicationText(admin, '受付後の処理が部署ごとに異なる', ['poster-id']);
    await expect(failure).rejects.toThrow('identity_lookup_failed');
    await expect(failure).rejects.not.toBeInstanceOf(PublicationPrivacyError);
  });

  test('対象のユーザーが見つからない場合も公開を拒否する', async () => {
    const { admin } = fakeAdmin({});
    await expect(checkPublicationText(admin, '受付後の処理', ['missing-id'])).rejects.toThrow('identity_lookup_failed');
  });

  test('識別に使える項目が足りない場合は、照合できないものとして拒否する', async () => {
    const { admin } = fakeAdmin({ 'poster-id': { data: { user: { id: 'poster-id' } } } });
    await expect(checkPublicationText(admin, '受付後の処理', ['poster-id'])).rejects.toThrow('identity_lookup_failed');
  });
});

describe('会社内の投稿者・依頼者の収集（companyPublicationIds）', () => {
  test('案件の作成者・担当者・依頼者・依頼の送信者を重複なく集める', async () => {
    const { admin } = fakeAdmin({}, {
      org_alignment_cases: { data: [{ id: 'case-1', created_by: 'poster-id' }, { id: 'case-2', created_by: null }] },
      org_alignment_requests: { data: [{ id: 'req-1', case_id: 'case-1', requested_by: 'requester-id' }] },
      org_alignment_case_owners: { data: [{ user_id: 'owner-id' }, { user_id: 'poster-id' }] },
      org_alignment_request_requesters: { data: [{ user_id: 'requester-id' }] },
    });
    const ids = await companyPublicationIds(admin, 'company-id');
    expect(ids.sort()).toEqual(['owner-id', 'poster-id', 'requester-id']);
  });

  test('案件の取得に失敗したら、照合対象を作らずに失敗させる', async () => {
    const { admin } = fakeAdmin({}, {
      org_alignment_cases: { data: null, error: new Error('db error') },
    });
    await expect(companyPublicationIds(admin, 'company-id')).rejects.toThrow('company_source_lookup_failed');
  });

  test('担当者・依頼者の取得に失敗したら、照合対象を作らずに失敗させる', async () => {
    const { admin } = fakeAdmin({}, {
      org_alignment_cases: { data: [{ id: 'case-1', created_by: 'poster-id' }] },
      org_alignment_case_owners: { data: null, error: new Error('db error') },
    });
    await expect(companyPublicationIds(admin, 'company-id')).rejects.toThrow('company_source_identity_lookup_failed');
  });
});

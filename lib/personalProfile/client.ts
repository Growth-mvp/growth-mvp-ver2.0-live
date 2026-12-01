import { supabase } from '@/utils/supabase/client';
import type { PersonalProfile, PersonalProfileInput } from './profile';

async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

async function request(path: string, init: RequestInit): Promise<Response> {
  const token = await getAccessToken();
  if (!token) throw new Error('unauthorized');
  return fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
}

export async function fetchPersonalProfile(companyId: string): Promise<PersonalProfile | null> {
  const res = await request(`/api/personal-profile?companyId=${encodeURIComponent(companyId)}`, { method: 'GET' });
  if (!res.ok) throw new Error(`personal_profile_fetch_${res.status}`);
  const body = (await res.json()) as { profile: PersonalProfile | null };
  return body.profile;
}

export async function savePersonalProfile(companyId: string, input: PersonalProfileInput): Promise<void> {
  const res = await request('/api/personal-profile', {
    method: 'PUT',
    body: JSON.stringify({ companyId, ...input }),
  });
  if (!res.ok) throw new Error(`personal_profile_save_${res.status}`);
}

export async function removeAllPersonalProfiles(): Promise<number> {
  const res = await request('/api/personal-profile?scope=all', { method: 'DELETE' });
  if (!res.ok) throw new Error(`personal_profile_delete_all_${res.status}`);
  const body = (await res.json()) as { deleted?: number };
  return typeof body.deleted === 'number' ? body.deleted : 0;
}

export async function removePersonalProfile(companyId: string): Promise<void> {
  const res = await request(`/api/personal-profile?companyId=${encodeURIComponent(companyId)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`personal_profile_delete_${res.status}`);
}

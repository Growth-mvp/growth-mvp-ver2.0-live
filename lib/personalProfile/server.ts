import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Department } from '@/types/strategy';
import {
  buildPersonalContextBlock,
  selectOwnedProjects,
  type ConsultingStyle,
  type PersonalProfile,
  type PersonalProfileInput,
  type PositionCategory,
} from './profile';

type ProfileRow = {
  position_category: PositionCategory;
  job_title: string | null;
  responsibilities: string | null;
  consulting_style: ConsultingStyle;
};

const SELECT_COLUMNS = 'position_category, job_title, responsibilities, consulting_style';

export async function getPersonalProfile(
  admin: SupabaseClient,
  userId: string,
  companyId: string
): Promise<PersonalProfile | null> {
  const { data, error } = await admin
    .from('user_company_profiles')
    .select(SELECT_COLUMNS)
    .eq('user_id', userId)
    .eq('company_id', companyId)
    .maybeSingle();
  if (error) throw new Error(`personal_profile_read_failed: ${error.message}`);
  if (!data) return null;
  const row = data as ProfileRow;
  return {
    positionCategory: row.position_category,
    jobTitle: row.job_title,
    responsibilities: row.responsibilities,
    consultingStyle: row.consulting_style,
  };
}

export async function upsertPersonalProfile(
  admin: SupabaseClient,
  userId: string,
  companyId: string,
  input: PersonalProfileInput
): Promise<void> {
  const { error } = await admin.from('user_company_profiles').upsert(
    {
      user_id: userId,
      company_id: companyId,
      position_category: input.positionCategory,
      job_title: input.jobTitle,
      responsibilities: input.responsibilities,
      consulting_style: input.consultingStyle,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id,company_id' }
  );
  if (error) throw new Error(`personal_profile_write_failed: ${error.message}`);
}

export async function deletePersonalProfile(
  admin: SupabaseClient,
  userId: string,
  companyId: string
): Promise<void> {
  const { error } = await admin
    .from('user_company_profiles')
    .delete()
    .eq('user_id', userId)
    .eq('company_id', companyId);
  if (error) throw new Error(`personal_profile_delete_failed: ${error.message}`);
}

export async function loadPersonalContextBlock(
  admin: SupabaseClient,
  params: {
    userId: string;
    companyId: string;
    departmentId: string | null;
    departments: Department[] | null | undefined;
  }
): Promise<string> {
  const profile = await getPersonalProfile(admin, params.userId, params.companyId);
  if (!profile) return '';

  const department = params.departmentId
    ? (params.departments ?? []).find((d) => String(d?.id) === String(params.departmentId))
    : undefined;

  return buildPersonalContextBlock({
    profile,
    departmentName: department?.name ?? null,
    ownedProjects: selectOwnedProjects(params.departments, params.userId),
  });
}

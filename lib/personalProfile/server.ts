import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Department } from '@/types/strategy';
import { selectStage56Sources } from '@/lib/ceoChat/contextSelection';
import { companionScopeOf, filterDepartmentsForScope } from '@/lib/companion/companionScope';
import {
  buildPersonalContextBlock,
  departmentContextOf,
  needsPersonalDetail,
  selectScopedProjects,
  type ConsultingStyle,
  type PersonalProfile,
  type PersonalProfileInput,
  type PositionCategory,
} from './profile';

type ProfileRow = {
  position_category: PositionCategory;
  job_title: string | null;
  grade_label?: string | null;
  responsibilities: string | null;
  consulting_style: ConsultingStyle;
};

const SELECT_COLUMNS = 'position_category, job_title, grade_label, responsibilities, consulting_style';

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
    gradeLabel: row.grade_label ?? null,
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
      grade_label: input.gradeLabel ?? null,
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

/* 所属を解除された企業の分を含め、本人の個人プロフィールをすべて消す。内容は返さない（件数のみ） */
export async function deleteAllPersonalProfiles(admin: SupabaseClient, userId: string): Promise<number> {
  const { data, error } = await admin.from('user_company_profiles').delete().eq('user_id', userId).select('company_id');
  if (error) throw new Error(`personal_profile_delete_failed: ${error.message}`);
  return Array.isArray(data) ? data.length : 0;
}

export async function loadPersonalContextBlock(
  admin: SupabaseClient,
  params: {
    userId: string;
    companyId: string;
    departmentId: string | null;
    departments: Department[] | null | undefined;
    role: string | null;
    question: string;
  }
): Promise<string> {
  const profile = await getPersonalProfile(admin, params.userId, params.companyId);
  if (!profile) return '';

  const department = departmentContextOf(params.departments, params.departmentId);
  const scope = companionScopeOf({ role: params.role, userId: params.userId, departmentId: params.departmentId });
  const scoped = scope ? filterDepartmentsForScope(params.departments ?? [], scope) : [];
  const sources = selectStage56Sources(params.question);

  return buildPersonalContextBlock({
    profile,
    departmentName: department?.name ?? null,
    department,
    ownedProjects: selectScopedProjects(scoped, params.userId, scope?.kind === 'DEPARTMENT'),
    detail: needsPersonalDetail(params.question) || sources.progress || sources.plan,
  });
}

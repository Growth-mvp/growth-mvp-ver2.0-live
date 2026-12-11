/* 通常の読み書きは利用者のトークンを付けたクライアントで行い、行単位の権限をDB側で強制する。
 * 署名検証済みの草案置換だけは、server-onlyなservice_roleクライアントから専用RPCを呼ぶ。 */
import type { SupabaseClient } from '@supabase/supabase-js';

import type { PlanDocEvent, PlanDocKey, PlanDocRecord } from './planDocumentStore';
import { patchColumns, rowToEvent, rowToRecord } from './planRecordMapping';
import type { ClaimResult, DraftReplaceResult, GatewayFailure, GatewayResult, IdentityRpcResult, PlanGateway, PlanPatch } from './planService';
import { verifyPreview } from './previewToken';

type DbError = { code?: string };

const failure = (err: DbError): GatewayFailure => {
  if (err.code === '23505') return 'DUPLICATE';
  if (err.code === '42501') return 'FORBIDDEN';
  if (err.code === 'PT409' || err.code === '40001') return 'CONFLICT';
  return 'ERROR';
};

export function createSupabasePlanGateway(
  client: SupabaseClient,
  draftReplacementClient: SupabaseClient,
  previewSecret: string,
): PlanGateway {
  const table = () => client.from('stage4_plan_documents');
  const keyFilter = <T extends { eq: (c: string, v: string) => T }>(q: T, key: PlanDocKey): T =>
    q.eq('company_id', key.companyId).eq('strategy_id', key.strategyId).eq('project_id', key.projectId);

  return {
    async membershipRole(userId, companyId): Promise<GatewayResult<string | null>> {
      const { data, error } = await client
        .from('company_members')
        .select('role')
        .eq('company_id', companyId)
        .eq('user_id', userId)
        .maybeSingle();
      if (error) return { ok: false, code: failure(error) };
      return { ok: true, value: data ? String((data as { role: unknown }).role) : null };
    },

    async listPlans(companyId, strategyId): Promise<GatewayResult<PlanDocRecord[]>> {
      const { data, error } = await table().select('*').eq('company_id', companyId).eq('strategy_id', strategyId);
      if (error) return { ok: false, code: failure(error) };
      return { ok: true, value: ((data ?? []) as Record<string, unknown>[]).map((row) => rowToRecord(row)) };
    },

    async findPlan(key): Promise<GatewayResult<PlanDocRecord | null>> {
      const { data, error } = await table()
        .select('*')
        .eq('company_id', key.companyId)
        .eq('strategy_id', key.strategyId)
        .eq('project_id', key.projectId)
        .maybeSingle();
      if (error) return { ok: false, code: failure(error) };
      return { ok: true, value: data ? rowToRecord(data as Record<string, unknown>) : null };
    },

    async listEvents(key): Promise<GatewayResult<PlanDocEvent[]>> {
      const { data, error } = await client
        .from('stage4_plan_document_events')
        .select('action, version, actor_user_id, created_at, payload')
        .eq('company_id', key.companyId)
        .eq('strategy_id', key.strategyId)
        .eq('project_id', key.projectId)
        .order('created_at', { ascending: true });
      if (error) return { ok: false, code: failure(error) };
      return { ok: true, value: (data ?? []).map((r) => rowToEvent(r as Record<string, unknown>)) };
    },

    async claimGeneration(key, userId): Promise<GatewayResult<ClaimResult>> {
      const inserted = await table()
        .insert({
          company_id: key.companyId,
          strategy_id: key.strategyId,
          project_id: key.projectId,
          status: 'GENERATING',
          created_by: userId,
          updated_by: userId,
        })
        .select('*')
        .single();
      if (!inserted.error && inserted.data) {
        return { ok: true, value: { claimed: true, record: rowToRecord(inserted.data as Record<string, unknown>) } };
      }
      if (inserted.error && failure(inserted.error) !== 'DUPLICATE') return { ok: false, code: failure(inserted.error) };

      const retry = await keyFilter(table().update({ status: 'GENERATING', updated_by: userId }), key)
        .eq('status', 'GENERATION_FAILED')
        .select('*')
        .maybeSingle();
      if (retry.error) return { ok: false, code: failure(retry.error) };
      if (retry.data) return { ok: true, value: { claimed: true, record: rowToRecord(retry.data as Record<string, unknown>) } };

      const existing = await table()
        .select('*')
        .eq('company_id', key.companyId)
        .eq('strategy_id', key.strategyId)
        .eq('project_id', key.projectId)
        .maybeSingle();
      if (existing.error || !existing.data) return { ok: false, code: 'ERROR' };
      return { ok: true, value: { claimed: false, existing: rowToRecord(existing.data as Record<string, unknown>) } };
    },

    async completeGeneration(key, userId, aiDraft): Promise<GatewayResult<PlanDocRecord | null>> {
      const { data, error } = await keyFilter(
        table().update({ status: 'DRAFT', ai_draft: aiDraft, updated_by: userId }),
        key
      )
        .eq('status', 'GENERATING')
        .select('*')
        .maybeSingle();
      if (error) return { ok: false, code: failure(error) };
      return { ok: true, value: data ? rowToRecord(data as Record<string, unknown>) : null };
    },

    async failGeneration(key, userId): Promise<GatewayResult<PlanDocRecord | null>> {
      const { data, error } = await keyFilter(table().update({ status: 'GENERATION_FAILED', updated_by: userId }), key)
        .eq('status', 'GENERATING')
        .select('*')
        .maybeSingle();
      if (error) return { ok: false, code: failure(error) };
      return { ok: true, value: data ? rowToRecord(data as Record<string, unknown>) : null };
    },

    async updatePlan(key, expectedVersion, patch: PlanPatch, userId): Promise<GatewayResult<PlanDocRecord | null>> {
      const cols = { ...patchColumns(patch, userId), version: expectedVersion + 1 };
      const { data, error } = await keyFilter(table().update(cols), key)
        .eq('version', expectedVersion)
        .eq('status', 'DRAFT')
        .select('*')
        .maybeSingle();
      if (error) return { ok: false, code: failure(error) };
      return { ok: true, value: data ? rowToRecord(data as Record<string, unknown>) : null };
    },

    async replaceDraft(key, expectedVersion, args, userId, previewToken): Promise<GatewayResult<DraftReplaceResult>> {
      // This client is server-only and uses service_role. It is intentionally used
      // for this single operation after the API has authenticated the user and
      // verified the signed preview. All other gateway operations use the user's JWT.
      if (!previewSecret || !verifyPreview(previewSecret, previewToken, key, args.aiDraft, expectedVersion, Date.now())) {
        return { ok: false, code: 'FORBIDDEN' };
      }
      const { data, error } = await draftReplacementClient.rpc('stage4_use_draft_verified', {
        p_company_id: key.companyId,
        p_strategy_id: key.strategyId,
        p_project_id: key.projectId,
        p_expected_version: expectedVersion,
        p_actor_user_id: userId,
        p_ai_draft: args.aiDraft,
        p_user_edits: args.userEdits,
      });
      if (error || !data) return { ok: false, code: error ? failure(error) : 'ERROR' };
      const out = data as { status?: string; row?: Record<string, unknown> };
      if (out.status === 'REPLACED' && out.row) {
        return { ok: true, value: { status: 'REPLACED', record: rowToRecord(out.row) } };
      }
      if (out.status === 'CONFLICT' || out.status === 'NOT_READY' || out.status === 'NOT_FOUND' || out.status === 'DENIED' || out.status === 'INVALID') {
        return { ok: true, value: { status: out.status } };
      }
      return { ok: false, code: 'ERROR' };
    },

    async readStrategyRow(companyId, strategyId) {
      const { data, error } = await client
        .from('strategy_data')
        .select('*')
        .eq('id', strategyId)
        .eq('company_id', companyId)
        .maybeSingle();
      if (error) return { ok: false, code: failure(error) };
      return { ok: true, value: data ? (data as Record<string, unknown>) : null };
    },

    async assignIdentity(args): Promise<GatewayResult<IdentityRpcResult>> {
      const { data, error } = await client.rpc('stage4_assign_project_identity', {
        p_company_id: args.companyId,
        p_strategy_id: args.strategyId,
        p_department_index: args.departmentIndex,
        p_project_index: args.projectIndex,
        p_expected_title: args.expectedTitle,
        p_expected_revision: args.expectedRevision,
        p_new_id: args.newId,
      });
      if (error || !data) return { ok: false, code: error ? failure(error) : 'ERROR' };
      return { ok: true, value: data as IdentityRpcResult };
    },
  };
}

import 'server-only';

import { createClient } from '@supabase/supabase-js';
import OpenAI from 'openai';

import { getOpenAIModelParamsForProcess } from '@/lib/modelConfig';
import { runWithRetryBudget } from '@/lib/server/aiCallMetrics';
import { getAuthUserIdFromBearer } from '@/lib/server/rbacGuard';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { buildStateFromDbRow } from '@/utils/supabase/strategy';

import { createMockModel } from './mockGenerate';
import { createPlanApi } from './planApi';
import { createSupabasePlanGateway } from './planGatewaySupabase';
import type { GenerateDeps, ModelReply } from './planGenerate';
import type { RawPlanInput, RawPlanStrategy } from './source';

/* テーブルが無いことを示すPostgreSQL（42P01）とPostgREST（PGRST205）のコード */
const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

const bearerOf = (req: Request): string | null => {
  const auth = req.headers.get('authorization') || '';
  return auth.toLowerCase().startsWith('bearer ') ? auth.slice(7) : null;
};

/* 利用者のトークンで読み書きするクライアント。行単位の権限は、データベース側の規則で強制される */
function userScopedClient(req: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';
  const token = bearerOf(req) ?? '';
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/* 1回の計画書生成のモデル呼び出しに使える時間。生成ルートの maxDuration（300秒）の内側に、保存の時間を残す */
const STAGE4_MODEL_BUDGET_MS = 280_000;

/* 実AIの呼び出し口。モデルの設定は既存の設定機構（config/models.json の stage4PlanDraft）を使う */
async function openAiCall(prompt: string): Promise<ModelReply> {
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0 });
  const params = getOpenAIModelParamsForProcess('stage4PlanDraft');
  const res = await runWithRetryBudget('stage4-plan-draft', STAGE4_MODEL_BUDGET_MS, (timeout) =>
    openai.chat.completions.create({ ...params, messages: [{ role: 'user', content: prompt }] }, { timeout }),
  );
  const choice = res.choices[0];
  return {
    text: choice?.message?.content ?? '',
    finishReason: choice?.finish_reason ?? null,
    model: res.model ?? null,
    usage: res.usage ?? null,
  };
}

export const stage4Generation: GenerateDeps = {
  now: () => new Date().toISOString(),
  currentYm: () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  },
  mapStrategy: (row) => ({ ...buildStateFromDbRow(row), id: row.id, company_id: row.company_id }) as unknown as RawPlanStrategy,
  modelFor: async (raw: RawPlanInput) =>
    process.env.STAGE4_PLAN_MODEL_MOCK === 'true' && process.env.NODE_ENV !== 'production'
      ? createMockModel(raw)
      : openAiCall,
};

export const stage4PlanApi = createPlanApi({
  verifyUser: (req) => getAuthUserIdFromBearer(getSupabaseAdmin(), req),
  gatewayFor: (req) => createSupabasePlanGateway(
    userScopedClient(req),
    getSupabaseAdmin(),
    process.env.STAGE4_PREVIEW_SECRET || '',
  ),
  enabled: process.env.STAGE4_PLAN_API_ENABLED === 'true',
  previewSecret: process.env.STAGE4_PREVIEW_SECRET || null,
  storeAvailable: async (req) => {
    const { error } = await userScopedClient(req).from('stage4_plan_documents').select('id').limit(0);
    return !error || !MISSING_TABLE_CODES.has(error.code ?? '');
  },
  generation: stage4Generation,
});

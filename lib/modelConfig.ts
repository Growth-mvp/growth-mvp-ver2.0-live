// lib/modelConfig.ts
import modelSpec from '@/config/models.json';

// 型定義
export type ProcessModelRole = 'reasoning' | 'lightweight';
export type ProcessKey = keyof typeof modelSpec.process_configs;

// Roles remain available to callers, but all text requests share one model.
export const TEXT_MODEL = modelSpec.ai_models.text;
export const INTENT_MAX_TOKENS = modelSpec.intentMaxTokens;
export const AI_MODELS = { reasoning: TEXT_MODEL, lightweight: TEXT_MODEL } as const;
export const MODEL_CONFIGURATIONS = modelSpec.process_configs;

function processSettings(key: ProcessKey) {
  const config = MODEL_CONFIGURATIONS[key];
  if (!config) throw new Error(`Unknown process: ${key}`);
  const { effort, maxCompletionTokens, jsonMode } = config;
  if (effort !== 'low' && effort !== 'medium' && effort !== 'high') {
    throw new Error(`Invalid reasoning effort for ${key}`);
  }
  return { effort: effort as 'low' | 'medium' | 'high', maxCompletionTokens, jsonMode };
}

export function getOpenAIModelParamsForProcess(
  processKey: ProcessKey,
  // Existing callers may supply sampling options. Never forward them to Luna.
  _options?: { temperature?: number; presencePenalty?: number; frequencyPenalty?: number },
) {
  const config = processSettings(processKey);
  return {
    model: TEXT_MODEL,
    max_completion_tokens: config.maxCompletionTokens,
    reasoning_effort: config.effort,
    ...(config.jsonMode ? { response_format: { type: 'json_object' as const } } : {}),
  };
}

export function getResponsesParamsForProcess(processKey: ProcessKey) {
  const config = processSettings(processKey);
  return {
    model: TEXT_MODEL,
    max_output_tokens: config.maxCompletionTokens,
    reasoning: { effort: config.effort },
  };
}

export function getTokenLimitParam(_model: string, value: number) {
  return { max_completion_tokens: value };
}

// ログ出力（既存コード用）
export function logModelUsage(processName: string, modelType: 'standard' | 'reasoning') {
  const model = modelType === 'standard' ? AI_MODELS.lightweight : AI_MODELS.reasoning;
  if (process.env.NODE_ENV === 'development' || process.env.DEBUG_AI_MODELS === '1') {
    console.log(`[AI] ${processName} → ${modelType} (${model})`);
  }
}

export function getModel(modelType: 'standard' | 'reasoning', processName?: string) {
  const model = modelType === 'standard' ? AI_MODELS.lightweight : AI_MODELS.reasoning;
  if (processName) {
    logModelUsage(processName, modelType);
  }
  return model;
}

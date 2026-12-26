import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { classifyLLM } from './intentRouter';
import { getOpenAIModelParamsForProcess, getResponsesParamsForProcess,
  MODEL_CONFIGURATIONS, TEXT_MODEL, type ProcessKey } from './modelConfig';

test.each(Object.keys(MODEL_CONFIGURATIONS) as ProcessKey[])('%s uses the shared Luna model and API-specific limits', key => {
  const config = MODEL_CONFIGURATIONS[key];
  const chat = getOpenAIModelParamsForProcess(key, { temperature: 0.5, frequencyPenalty: 1, presencePenalty: 1 });
  expect(chat).toEqual({
    model: 'gpt-6-luna', max_completion_tokens: config.maxCompletionTokens, reasoning_effort: config.effort,
    ...(config.jsonMode ? { response_format: { type: 'json_object' } } : {}),
  });
  expect(getResponsesParamsForProcess(key)).toEqual({
    model: 'gpt-6-luna', max_output_tokens: config.maxCompletionTokens, reasoning: { effort: config.effort },
  });
});

test('stage4PlanDraft asks the API for a JSON object', () => {
  expect(getOpenAIModelParamsForProcess('stage4PlanDraft')).toMatchObject({ response_format: { type: 'json_object' } });
});

test('stage2Midterm has enough completion budget for the required handoff fields', () => {
  expect(getOpenAIModelParamsForProcess('stage2Midterm')).toMatchObject({
    max_completion_tokens: 4000,
    response_format: { type: 'json_object' },
  });
});

test('intent classification runs without reasoning or sampling overrides', async () => {
  const create = jest.fn(async (_params: unknown) => ({ choices: [] }));
  await classifyLLM({ chat: { completions: { create } } }, '相談です');
  expect(create.mock.calls[0][0]).toMatchObject({ model: TEXT_MODEL, reasoning_effort: 'none' });
  expect(create.mock.calls[0][0]).not.toHaveProperty('temperature');
});

test('runtime code cannot bypass the central text model setting', () => {
  const violations: string[] = [];
  function scan(dir: string) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, file.name);
      if (file.isDirectory()) scan(path);
      else if (/\.[jt]sx?$/.test(path) && !/\.(test|spec)\./.test(path)) {
        if (/gpt-(?:4o|4\.1|5\.6-luna|6-luna)|process\.env\.(?:NEXT_PUBLIC_)?OPENAI_MODEL/i.test(readFileSync(path, 'utf8'))) violations.push(path);
      }
    }
  }
  ['app', 'lib', 'components', 'utils'].forEach(scan);
  expect(violations).toEqual([]);
});

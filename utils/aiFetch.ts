import { authFetchJson } from '@/utils/authFetch';
import { runAiProcess, type AiProcessMode } from '@/store/aiProcessingStore';

/* AIを呼ぶ通信を、処理中の表示（処理状態ストア）で包む。通信の内容や戻り値は authFetchJson と同じ */
export function aiFetchJson<T>(
  task: { kind: string; label: string; mode?: AiProcessMode },
  input: RequestInfo | URL,
  init: RequestInit & { json?: unknown } = {},
): Promise<T> {
  return runAiProcess(task, () => authFetchJson<T>(input, init));
}

/* 生の fetch をAI処理として包む。HTTPエラーは投げないため、呼び出し側の判定はそのまま行う */
export function aiFetch(
  task: { kind: string; label: string; mode?: AiProcessMode },
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  return runAiProcess(task, () => fetch(input, init), (response) => !response.ok);
}

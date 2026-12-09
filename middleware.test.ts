/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import { RATE_LIMIT_RULES } from './lib/server/rateLimitPolicy';

const PER_MINUTE = RATE_LIMIT_RULES.aiGenerationPerMinute;
const PER_DAY = RATE_LIMIT_RULES.aiGenerationPerDay;

const mockGetUser = jest.fn();
const mockRedisLimit = jest.fn();

jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: (...args: unknown[]) => mockGetUser(...args) } }),
}));
jest.mock('@upstash/redis', () => ({
  Redis: class {
    constructor(_: unknown) {}
  },
}));
jest.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    static slidingWindow() {
      return {};
    }
    limit(key: string) {
      return mockRedisLimit(key);
    }
  },
}));

const BASE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://project.example.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'publishable-test',
};

const originalEnv = { ...process.env };

function loadMiddleware(env: Record<string, string | undefined>): (req: NextRequest) => Promise<Response> {
  Object.assign(process.env, BASE_ENV);
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  let mod: { middleware: (req: NextRequest) => Promise<Response> } | undefined;
  jest.isolateModules(() => {
    mod = require('./middleware');
  });
  return mod!.middleware;
}

function req(path: string, opts: { token?: string; ip?: string } = {}): NextRequest {
  const headers: Record<string, string> = { 'x-forwarded-for': opts.ip ?? '203.0.113.7' };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return new NextRequest(new URL(path, 'https://app.example.test'), { method: 'POST', headers });
}

async function run(mw: (r: NextRequest) => Promise<Response>, times: number, make: (i: number) => NextRequest) {
  const statuses: number[] = [];
  for (let i = 0; i < times; i++) statuses.push((await mw(make(i))).status);
  return statuses;
}

const asUser = (id: string) => ({ data: { user: { id } }, error: null });

afterEach(() => {
  process.env = { ...originalEnv } as NodeJS.ProcessEnv;
});

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: null }, error: { message: 'invalid' } });
  mockRedisLimit.mockResolvedValue({ success: true, remaining: 99 });
});

describe('middleware（Redis 未設定：メモリで制限する）', () => {
  const env = { UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined };

  it('未認証の AI 生成ルートは IP ごとに 30 回/分まで。31 回目は 429', async () => {
    const mw = loadMiddleware(env);
    const statuses = await run(mw, 31, () => req('/api/generate-advice'));
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it('偽造・無効なトークンは未認証として扱う（トークンを変えても IP の枠は増えない）', async () => {
    const mw = loadMiddleware(env);
    const statuses = await run(mw, 31, (i) => req('/api/generate-advice', { token: `forged-${i}` }));
    expect(statuses[30]).toBe(429);
    expect(mockGetUser).toHaveBeenCalled();
  });

  it('認証済みユーザーの生成系は、検証済みのユーザー ID ごとに 1 分あたりの上限まで', async () => {
    const mw = loadMiddleware(env);
    mockGetUser.mockImplementation(async (token: string) => asUser(token === 'tok-a' ? 'user-a' : 'user-b'));
    const a = await run(mw, PER_MINUTE + 1, () => req('/api/generate-advice', { token: 'tok-a' }));
    expect(a.slice(0, PER_MINUTE).every((s) => s === 200)).toBe(true);
    expect(a[PER_MINUTE]).toBe(429);
    const b = await run(mw, 1, () => req('/api/generate-advice', { token: 'tok-b' }));
    expect(b[0]).toBe(200);
  });

  it('生成系の 1 日の上限も効く（分の上限は時刻を進めて回避）', async () => {
    const mw = loadMiddleware(env);
    mockGetUser.mockResolvedValue(asUser('user-day'));
    const base = Date.now();
    const nowSpy = jest.spyOn(Date, 'now');
    const statuses: number[] = [];
    try {
      for (let i = 0; i < PER_DAY + 1; i++) {
        nowSpy.mockReturnValue(base + Math.floor(i / PER_MINUTE) * 61_000);
        statuses.push((await mw(req('/api/generate-advice', { token: 't' }))).status);
      }
    } finally {
      nowSpy.mockRestore();
    }
    expect(statuses.slice(0, PER_DAY).every((s) => s === 200)).toBe(true);
    expect(statuses[PER_DAY]).toBe(429);
  });

  it('相談と経営点検は、生成系の枠を使い切っても別の枠で受け付ける', async () => {
    const mw = loadMiddleware(env);
    mockGetUser.mockResolvedValue(asUser('user-split'));
    const exhausted = await run(mw, PER_MINUTE + 1, () => req('/api/generate-advice', { token: 't' }));
    expect(exhausted[PER_MINUTE]).toBe(429);
    const consult = await run(mw, 1, () => req('/api/ask-ceo-agent', { token: 't' }));
    expect(consult[0]).toBe(200);
    const companion = await run(mw, 1, () => req('/api/companion/risk-review', { token: 't' }));
    expect(companion[0]).toBe(200);
  });

  it('相談の上限は、上限の種類（分・日）を本文で返す', async () => {
    const mw = loadMiddleware(env);
    mockGetUser.mockResolvedValue(asUser('user-consult'));
    await run(mw, PER_MINUTE, () => req('/api/ask-ceo-agent', { token: 't' }));
    const res = await mw(req('/api/ask-ceo-agent', { token: 't' }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'Too Many Requests', limit: 'consult_minute' });
  });

  it('AI 到達系（一覧など）は、ユーザーごとに 60 回/分', async () => {
    const mw = loadMiddleware(env);
    mockGetUser.mockResolvedValue(asUser('user-api'));
    const statuses = await run(mw, 61, () => req('/api/stage4/plan-documents/list', { token: 't' }));
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses[60]).toBe(429);
  });

  it('招待は認証済みユーザーで 10 回/時', async () => {
    const mw = loadMiddleware(env);
    mockGetUser.mockResolvedValue(asUser('user-inv'));
    const statuses = await run(mw, 11, () => req('/api/invites/create', { token: 't' }));
    expect(statuses[10]).toBe(429);
  });

  it('対象外の API は制限せず、検証もしない', async () => {
    const mw = loadMiddleware(env);
    const statuses = await run(mw, 40, () => req('/api/companies/list'));
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(mockGetUser).not.toHaveBeenCalled();
  });
});

describe('middleware（Redis 設定あり）', () => {
  const env = { UPSTASH_REDIS_REST_URL: 'https://redis.example.test', UPSTASH_REDIS_REST_TOKEN: 'redis-test' };

  it('Upstash が正常なら、その判定を使う（429 の応答に backend=upstash）', async () => {
    const mw = loadMiddleware(env);
    mockRedisLimit.mockResolvedValue({ success: false, remaining: 0 });
    const res = await mw(req('/api/generate-advice'));
    expect(res.status).toBe(429);
    expect(res.headers.get('x-ratelimit-backend')).toBe('upstash');
  });

  it('Upstash が障害（例外）でも、メモリで制限を続ける（無制限にしない）', async () => {
    const mw = loadMiddleware(env);
    mockRedisLimit.mockRejectedValue(new Error('redis down'));
    mockGetUser.mockResolvedValue(asUser('user-down'));
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const statuses = await run(mw, PER_MINUTE + 1, () => req('/api/generate-advice', { token: 't' }));
    errSpy.mockRestore();
    expect(statuses.slice(0, PER_MINUTE).every((s) => s === 200)).toBe(true);
    expect(statuses[PER_MINUTE]).toBe(429);
  });
});

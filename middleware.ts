import { NextRequest, NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Redis } from '@upstash/redis';
import { classifyApiPath, RATE_LIMIT_RULES } from '@/lib/server/rateLimitPolicy';
import { createRateLimiter, type LimitResult, type RateLimiter } from '@/lib/server/rateLimiter';

/**
 * API のレート制限（AI 呼び出しの費用を守る）
 *
 * - 対象は /api 配下すべて。分類は lib/server/rateLimitPolicy.ts で行う。
 * - ユーザー単位の識別子は、Supabase Auth で検証したユーザー ID のみ使う（署名検証なしの JWT は使わない）。
 * - IP 単位の制限は、認証の有無にかかわらず併用する。
 * - Redis（Upstash）が未設定または障害のときは、インスタンス内のメモリ制限で代替する（無制限にはしない）。
 * - 制限の判定中に例外が起きた AI 系の API は通さない（503）。
 */

const redis =
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
    ? new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
      })
    : null;

if (!redis) {
  const message = 'Upstash Redis is not configured. Using in-memory rate limits on each instance.';
  if (process.env.NODE_ENV === 'production') {
    console.error(`[middleware] CRITICAL: ${message}`);
  } else {
    console.warn(`[middleware] ${message}`);
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const limiters: Record<
  | 'aiMinute' | 'aiDay' | 'consultMinute' | 'consultDay' | 'companionMinute' | 'companionDay'
  | 'aiApiMinute' | 'invite' | 'member' | 'ipUnauth' | 'ipAuth',
  RateLimiter
> = {
  aiMinute: createRateLimiter({ name: 'ai_gen_min', redis, limit: RATE_LIMIT_RULES.aiGenerationPerMinute, window: '1 m', windowMs: MINUTE }),
  aiDay: createRateLimiter({ name: 'ai_gen_day', redis, limit: RATE_LIMIT_RULES.aiGenerationPerDay, window: '24 h', windowMs: DAY }),
  consultMinute: createRateLimiter({ name: 'consult_min', redis, limit: RATE_LIMIT_RULES.aiConsultPerMinute, window: '1 m', windowMs: MINUTE }),
  consultDay: createRateLimiter({ name: 'consult_day', redis, limit: RATE_LIMIT_RULES.aiConsultPerDay, window: '24 h', windowMs: DAY }),
  companionMinute: createRateLimiter({ name: 'companion_min', redis, limit: RATE_LIMIT_RULES.aiCompanionPerMinute, window: '1 m', windowMs: MINUTE }),
  companionDay: createRateLimiter({ name: 'companion_day', redis, limit: RATE_LIMIT_RULES.aiCompanionPerDay, window: '24 h', windowMs: DAY }),
  aiApiMinute: createRateLimiter({ name: 'ai_api_min', redis, limit: RATE_LIMIT_RULES.aiApiPerMinute, window: '1 m', windowMs: MINUTE }),
  invite: createRateLimiter({ name: 'invite_per_hour', redis, limit: RATE_LIMIT_RULES.invitePerHour, window: '1 h', windowMs: HOUR }),
  member: createRateLimiter({ name: 'member_per_hour', redis, limit: RATE_LIMIT_RULES.memberPerHour, window: '1 h', windowMs: HOUR }),
  ipUnauth: createRateLimiter({ name: 'ip_unauth_min', redis, limit: RATE_LIMIT_RULES.ipUnauthPerMinute, window: '1 m', windowMs: MINUTE }),
  ipAuth: createRateLimiter({ name: 'ip_auth_min', redis, limit: RATE_LIMIT_RULES.ipAuthPerMinute, window: '1 m', windowMs: MINUTE }),
};

let authClient: SupabaseClient | null = null;

function getAuthClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  if (!authClient) {
    authClient = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }
  return authClient;
}

function bearerToken(req: NextRequest): string | null {
  const match = /^bearer\s+(\S+)$/i.exec(req.headers.get('authorization') || '');
  return match ? match[1] : null;
}

/** Supabase Auth で検証したユーザー ID（署名・期限・セッションを確認）。失敗時は null */
async function verifiedUserId(token: string): Promise<string | null> {
  const client = getAuthClient();
  if (!client) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      client.auth.getUser(token),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 3_000);
      }),
    ]);
    if (!result || result.error || !result.data.user?.id) return null;
    return result.data.user.id;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function clientIp(req: NextRequest): string {
  const ip = (req as NextRequest & { ip?: string }).ip;
  return ip || req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '0.0.0.0';
}

function tooManyRequests(result: LimitResult, limit?: string): NextResponse {
  return NextResponse.json(
    { error: 'Too Many Requests', ...(limit ? { limit } : {}) },
    {
      status: 429,
      headers: {
        'RateLimit-Remaining': String(result.remaining),
        'X-RateLimit-Backend': result.backend,
      },
    }
  );
}

export async function middleware(req: NextRequest) {
  const cls = classifyApiPath(req.nextUrl.pathname);
  if (!cls) return NextResponse.next();

  const token = bearerToken(req);
  const userId = token ? await verifiedUserId(token) : null;
  const ip = clientIp(req);

  try {
    const ipResult = await (userId ? limiters.ipAuth : limiters.ipUnauth).limit(`ip:${ip}`);
    if (!ipResult.success) return tooManyRequests(ipResult);

    // 未認証は、ルート側で 401 を返す（費用は発生しない）
    if (!userId) return NextResponse.next();

    if (cls.kind === 'ai-generation') {
      const minute = await limiters.aiMinute.limit(`user:${userId}:min`);
      if (!minute.success) return tooManyRequests(minute);
      const day = await limiters.aiDay.limit(`user:${userId}:day`);
      if (!day.success) return tooManyRequests(day);
    } else if (cls.kind === 'ai-consult') {
      const minute = await limiters.consultMinute.limit(`user:${userId}:consult:min`);
      if (!minute.success) return tooManyRequests(minute, 'consult_minute');
      const day = await limiters.consultDay.limit(`user:${userId}:consult:day`);
      if (!day.success) return tooManyRequests(day, 'consult_day');
    } else if (cls.kind === 'ai-companion') {
      const minute = await limiters.companionMinute.limit(`user:${userId}:companion:min`);
      if (!minute.success) return tooManyRequests(minute, 'companion_minute');
      const day = await limiters.companionDay.limit(`user:${userId}:companion:day`);
      if (!day.success) return tooManyRequests(day, 'companion_day');
    } else if (cls.kind === 'ai-api') {
      const minute = await limiters.aiApiMinute.limit(`user:${userId}:api`);
      if (!minute.success) return tooManyRequests(minute);
    } else {
      const limiter = cls.scope === 'invite' ? limiters.invite : limiters.member;
      const result = await limiter.limit(`user:${userId}:${cls.scope}`);
      if (!result.success) return tooManyRequests(result);
    }
  } catch (error) {
    console.error('[middleware] Rate limiting error:', error);
    if (cls.kind !== 'management') {
      return NextResponse.json({ error: 'rate_limit_check_failed' }, { status: 503 });
    }
  }

  return NextResponse.next();
}

// /api 配下はすべて対象にし、分類は rateLimitPolicy で行う（matcher と分類の不一致を作らない）
export const config = {
  matcher: ['/api/:path*'],
};

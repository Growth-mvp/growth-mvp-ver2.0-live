import { Ratelimit, type Duration } from '@upstash/ratelimit';
import type { Redis } from '@upstash/redis';

export type LimitResult = { success: boolean; remaining: number; backend: 'upstash' | 'memory' };

export interface RateLimiter {
  limit(key: string): Promise<LimitResult>;
}

/** インスタンス内のスライディングウィンドウ（Redis が使えないときの上限を保つための代替） */
export class MemorySlidingWindow {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000
  ) {}

  take(key: string, now = Date.now()): { success: boolean; remaining: number } {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.limit) {
      this.hits.delete(key);
      this.hits.set(key, recent);
      return { success: false, remaining: 0 };
    }
    recent.push(now);
    this.hits.delete(key);
    this.hits.set(key, recent);
    if (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    return { success: true, remaining: this.limit - recent.length };
  }
}

export function createRateLimiter(opts: {
  name: string;
  redis: Redis | null;
  limit: number;
  window: Duration;
  windowMs: number;
}): RateLimiter {
  const memory = new MemorySlidingWindow(opts.limit, opts.windowMs);
  const upstash = opts.redis
    ? new Ratelimit({
        redis: opts.redis,
        prefix: `ratelimit:${opts.name}`,
        limiter: Ratelimit.slidingWindow(opts.limit, opts.window),
      })
    : null;

  return {
    async limit(key: string): Promise<LimitResult> {
      if (upstash) {
        try {
          const r = await upstash.limit(key);
          return { success: r.success, remaining: r.remaining, backend: 'upstash' };
        } catch (error) {
          console.error(`[rate-limit] Upstash error (${opts.name}); falling back to in-memory limit:`, error);
        }
      }
      const m = memory.take(key);
      return { ...m, backend: 'memory' };
    },
  };
}

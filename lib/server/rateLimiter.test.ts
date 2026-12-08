/**
 * @jest-environment node
 */
import { MemorySlidingWindow, createRateLimiter } from './rateLimiter';

describe('MemorySlidingWindow', () => {
  it('上限まで通し、上限を超えたら拒否する', () => {
    const w = new MemorySlidingWindow(3, 60_000);
    expect(w.take('a', 0)).toEqual({ success: true, remaining: 2 });
    expect(w.take('a', 1)).toEqual({ success: true, remaining: 1 });
    expect(w.take('a', 2)).toEqual({ success: true, remaining: 0 });
    expect(w.take('a', 3)).toEqual({ success: false, remaining: 0 });
  });

  it('ウィンドウを過ぎた分は枠に戻る', () => {
    const w = new MemorySlidingWindow(1, 1_000);
    expect(w.take('a', 0).success).toBe(true);
    expect(w.take('a', 500).success).toBe(false);
    expect(w.take('a', 1_001).success).toBe(true);
  });

  it('キーごとに独立して数える', () => {
    const w = new MemorySlidingWindow(1, 60_000);
    expect(w.take('a', 0).success).toBe(true);
    expect(w.take('b', 0).success).toBe(true);
  });
});

describe('createRateLimiter（Redis 未設定・障害時の代替）', () => {
  it('Redis が無ければメモリで制限する（無制限にしない）', async () => {
    const limiter = createRateLimiter({ name: 't', redis: null, limit: 2, window: '1 m', windowMs: 60_000 });
    const results = [await limiter.limit('k'), await limiter.limit('k'), await limiter.limit('k')];
    expect(results.map((r) => r.success)).toEqual([true, true, false]);
    expect(results.every((r) => r.backend === 'memory')).toBe(true);
  });
});

import { AppError } from '@postrota/shared';
import type { Redis } from 'ioredis';

const HIT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('PTTL', KEYS[1])}`;

/** Fixed-window counter shared by all API instances. Fails closed when Redis is down. */
export class RateLimiter {
  constructor(private readonly redis: Redis) {}

  async consume(name: string, limit: number, windowSeconds: number): Promise<void> {
    let count: number;
    let ttlMs: number;
    try {
      [count, ttlMs] = (await this.redis.eval(HIT, 1, this.key(name), windowSeconds * 1000)) as [
        number,
        number,
      ];
    } catch {
      throw new AppError('service_unavailable', 'Rate limiter is unavailable');
    }
    if (count > limit) {
      const retryAfter = Math.max(1, Math.ceil(ttlMs / 1000));
      throw new AppError('rate_limited', 'Too many requests', undefined, retryAfter);
    }
  }

  async reset(name: string): Promise<void> {
    await this.redis.del(this.key(name)).catch(() => undefined);
  }

  private key(name: string) {
    return `postrota:rl:${name}`;
  }
}

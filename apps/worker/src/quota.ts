import type { QuotaState, Tx } from '@postrota/database';
import { QUOTA_PERIODS, quotaKey } from '@postrota/shared';
import type { Redis } from 'ioredis';

/**
 * Checks every window first and only then counts, in one step, so parallel workers cannot pass a
 * limit together. The database value is used when it is higher, which restores lost counters.
 */
const RESERVE = `
local units, now = tonumber(ARGV[1]), tonumber(ARGV[2])
local used = {}
for i = 1, 3 do
  local base = 3 * i
  used[i] = math.max(tonumber(redis.call('GET', KEYS[i]) or '0'), tonumber(ARGV[base]))
  local limit = tonumber(ARGV[base + 1])
  if limit >= 0 and used[i] + units > limit then return {'full', i} end
end
local interval, maxWait = tonumber(ARGV[12]), tonumber(ARGV[13])
local wait = 0
if interval > 0 then
  local slot = math.max(now, tonumber(redis.call('GET', KEYS[4]) or '0'))
  wait = slot - now
  if wait > maxWait then return {'rate', wait} end
  redis.call('SET', KEYS[4], slot + interval, 'PX', wait + interval + 1000)
end
for i = 1, 3 do redis.call('SET', KEYS[i], used[i] + units, 'PXAT', ARGV[3 * i + 2]) end
return {'ok', wait}`;

const RELEASE = `
for i = 1, 3 do
  if redis.call('EXISTS', KEYS[i]) == 1 then redis.call('DECRBY', KEYS[i], ARGV[1]) end
end`;

/** A send may wait this long for its turn. Longer waits go back to the queue. */
const MAX_WAIT_MS = 5000;

export type Reservation =
  { ok: true; waitMs: number } | { ok: false; reason: 'quota' | 'rate'; retryAt: Date };

export class QuotaService {
  constructor(private readonly redis: Redis) {}

  async reserve(
    providerId: string,
    { windows, used, limits, ratePerSecond }: QuotaState,
    units: number,
    now: Date,
  ): Promise<Reservation> {
    const [result, value] = (await this.redis.eval(
      RESERVE,
      4,
      ...this.keys(providerId, windows),
      `postrota:rate:${providerId}`,
      units,
      now.getTime(),
      ...QUOTA_PERIODS.flatMap((period) => [
        used[period],
        limits?.[period] ?? -1,
        windows[period].end.getTime(),
      ]),
      ratePerSecond ? Math.ceil(1000 / ratePerSecond) : 0,
      MAX_WAIT_MS,
    )) as ['ok' | 'full' | 'rate', number];
    if (result === 'ok') return { ok: true, waitMs: value };
    if (result === 'full') {
      return { ok: false, reason: 'quota', retryAt: windows[QUOTA_PERIODS[value - 1]!].end };
    }
    // Spread out, so waiting emails do not all come back at the same moment.
    const spread = value + Math.random() * 10_000;
    return { ok: false, reason: 'rate', retryAt: new Date(now.getTime() + spread) };
  }

  /** The permanent count, written in the transaction that creates the attempt. */
  async count(
    tx: Tx,
    provider: { id: string; organizationId: string },
    { windows }: QuotaState,
    units: number,
  ): Promise<void> {
    for (const period of QUOTA_PERIODS) {
      await tx.$executeRaw`
        INSERT INTO provider_usage ("providerId", "organizationId", period, "periodStart", used, "updatedAt")
        VALUES (${provider.id}::uuid, ${provider.organizationId}::uuid, ${period}::"UsagePeriod",
                ${windows[period].start}, GREATEST(${units}::int, 0), now())
        ON CONFLICT ("providerId", period, "periodStart")
        DO UPDATE SET used = GREATEST(provider_usage.used + ${units}::int, 0), "updatedAt" = now()`;
    }
  }

  /** Gives back a reservation of an email that the provider certainly did not take. */
  async release(providerId: string, { windows }: QuotaState, units: number): Promise<void> {
    await this.redis.eval(RELEASE, 3, ...this.keys(providerId, windows), units);
  }

  /** Position in the rotation of a project, shared by all workers. */
  nextTurn(projectId: string): Promise<number> {
    return this.redis.incr(`postrota:turn:${projectId}`);
  }

  private keys(providerId: string, windows: QuotaState['windows']) {
    return QUOTA_PERIODS.map((period) => quotaKey(providerId, period, windows[period].start));
  }
}

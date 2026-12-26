import { describe, expect, it } from 'vitest';
import { effectiveLimits, quotaWindow, type QuotaSettings } from './quota.js';

const window = (...args: Parameters<typeof quotaWindow>) => {
  const { start, end } = quotaWindow(...args);
  return [start.toISOString(), end.toISOString()];
};

describe('quotaWindow', () => {
  it('follows the time zone of the provider', () => {
    const now = new Date('2026-03-10T22:30:00Z');
    expect(window('hour', now)).toEqual(['2026-03-10T22:00:00.000Z', '2026-03-10T23:00:00.000Z']);
    expect(window('day', now)).toEqual(['2026-03-10T00:00:00.000Z', '2026-03-11T00:00:00.000Z']);
    expect(window('day', now, 'Europe/Istanbul')).toEqual([
      '2026-03-10T21:00:00.000Z',
      '2026-03-11T21:00:00.000Z',
    ]);
  });

  it('handles days with a clock change', () => {
    const now = new Date('2026-03-29T12:00:00Z');
    expect(window('day', now, 'Europe/Berlin')).toEqual([
      '2026-03-28T23:00:00.000Z',
      '2026-03-29T22:00:00.000Z',
    ]);
  });

  it('supports months that start on another day, across a new year', () => {
    expect(window('month', new Date('2027-01-05T00:00:00Z'), 'UTC', 15)).toEqual([
      '2026-12-15T00:00:00.000Z',
      '2027-01-15T00:00:00.000Z',
    ]);
    expect(window('month', new Date('2026-12-31T23:59:59Z'))).toEqual([
      '2026-12-01T00:00:00.000Z',
      '2027-01-01T00:00:00.000Z',
    ]);
  });
});

describe('effectiveLimits', () => {
  const NONE: QuotaSettings = {
    hourlyLimit: null,
    dailyLimit: null,
    monthlyLimit: null,
    freeDailyLimit: null,
    freeMonthlyLimit: null,
    costPerThousand: null,
    monthlySpendLimit: null,
    resetTimezone: 'UTC',
    monthlyResetDay: 1,
  };

  it('stops at the free allowance unless paid sending is allowed', () => {
    const quota = { ...NONE, dailyLimit: 1000, freeDailyLimit: 300, freeMonthlyLimit: 9000 };
    expect(effectiveLimits(quota, false)).toEqual({ hour: null, day: 300, month: 9000 });
    expect(effectiveLimits(quota, true)).toEqual({ hour: null, day: 1000, month: null });
  });

  it('excludes paid-only providers and caps spending', () => {
    const quota = { ...NONE, costPerThousand: 0.1, monthlySpendLimit: 5 };
    expect(effectiveLimits(quota, false)).toBeNull();
    expect(effectiveLimits(quota, true)?.month).toBe(50_000);
    expect(effectiveLimits({ ...quota, freeMonthlyLimit: 3000 }, true)?.month).toBe(53_000);
  });
});

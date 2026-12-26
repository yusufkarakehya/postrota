export const QUOTA_PERIODS = ['hour', 'day', 'month'] as const;
export type QuotaPeriod = (typeof QUOTA_PERIODS)[number];

/** Redis counter of one window. */
export const quotaKey = (providerId: string, period: QuotaPeriod, start: Date) =>
  `postrota:quota:${providerId}:${period}:${start.getTime()}`;

export interface QuotaSettings {
  hourlyLimit: number | null;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  freeDailyLimit: number | null;
  freeMonthlyLimit: number | null;
  costPerThousand: number | null;
  monthlySpendLimit: number | null;
  resetTimezone: string;
  monthlyResetDay: number;
}

export interface QuotaWindow {
  start: Date;
  end: Date;
}
export type QuotaLimits = Record<QuotaPeriod, number | null>;

interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

function localTime(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(date);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

function offsetMs(date: Date, timeZone: string): number {
  const { year, month, day, hour, minute, second } = localTime(date, timeZone);
  const local = Date.UTC(year, month - 1, day, hour, minute, second);
  return local - Math.floor(date.getTime() / 1000) * 1000;
}

/** Date.UTC accepts overflowing days and months, so callers may pass day 32 or month 13. */
function midnight({ year, month, day }: CalendarDay, timeZone: string): Date {
  const local = Date.UTC(year, month - 1, day);
  const guess = local - offsetMs(new Date(local), timeZone);
  // A second pass, because the first may have used the offset from before a clock change.
  return new Date(local - offsetMs(new Date(guess), timeZone));
}

/** The window that contains `now`. Days and months follow the provider's own reset time. */
export function quotaWindow(
  period: QuotaPeriod,
  now: Date,
  timeZone = 'UTC',
  monthlyResetDay = 1,
): QuotaWindow {
  if (period === 'hour') {
    const hour = 60 * 60 * 1000;
    const start = Math.floor(now.getTime() / hour) * hour;
    return { start: new Date(start), end: new Date(start + hour) };
  }
  const today = localTime(now, timeZone);
  if (period === 'day') {
    return {
      start: midnight(today, timeZone),
      end: midnight({ ...today, day: today.day + 1 }, timeZone),
    };
  }
  const month = today.day >= monthlyResetDay ? today.month : today.month - 1;
  const at = (value: number) =>
    midnight({ year: today.year, month: value, day: monthlyResetDay }, timeZone);
  return { start: at(month), end: at(month + 1) };
}

const smallest = (...values: (number | null)[]): number | null => {
  const limits = values.filter((value) => value !== null);
  return limits.length > 0 ? Math.min(...limits) : null;
};

/**
 * What a provider may send per period. Returns null when it only sends for money and the project
 * did not allow that.
 *
 * The spend limit is turned into a number of emails. A free daily allowance is not subtracted from
 * the bill, so spending stops early rather than late.
 */
export function effectiveLimits(quota: QuotaSettings, allowPaid: boolean): QuotaLimits | null {
  const { hourlyLimit, dailyLimit, monthlyLimit, freeDailyLimit, freeMonthlyLimit } = quota;
  const isFree = freeDailyLimit !== null || freeMonthlyLimit !== null;
  const cost = quota.costPerThousand ?? 0;
  if (!allowPaid) {
    if (cost > 0 && !isFree) return null;
    return {
      hour: hourlyLimit,
      day: smallest(dailyLimit, freeDailyLimit),
      month: smallest(monthlyLimit, freeMonthlyLimit),
    };
  }
  const affordable =
    cost > 0 && quota.monthlySpendLimit !== null
      ? (freeMonthlyLimit ?? 0) + Math.floor((quota.monthlySpendLimit / cost) * 1000)
      : null;
  return { hour: hourlyLimit, day: dailyLimit, month: smallest(monthlyLimit, affordable) };
}

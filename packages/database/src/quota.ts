import {
  effectiveLimits,
  QUOTA_PERIODS,
  quotaWindow,
  type QuotaLimits,
  type QuotaPeriod,
  type QuotaSettings,
  type QuotaWindow,
} from '@postrota/shared';
import type { Tx } from './client.js';
import type { ProviderQuota } from './generated/client.js';

export interface QuotaState {
  windows: Record<QuotaPeriod, QuotaWindow>;
  used: Record<QuotaPeriod, number>;
  /** Null when only paid sending is left and the project does not allow it. */
  limits: QuotaLimits | null;
  settings: QuotaSettings;
  ratePerSecond: number | null;
  refundOnFailure: boolean;
}

const NO_QUOTA = {
  ratePerSecond: null,
  hourlyLimit: null,
  dailyLimit: null,
  monthlyLimit: null,
  freeDailyLimit: null,
  freeMonthlyLimit: null,
  costPerThousand: null,
  monthlySpendLimit: null,
  resetTimezone: 'UTC',
  monthlyResetDay: 1,
  refundOnFailure: false,
};

export async function loadQuotaStates(
  tx: Tx,
  providers: { id: string; quota: ProviderQuota | null }[],
  allowPaid: boolean,
  now: Date,
): Promise<Map<string, QuotaState>> {
  const states = new Map<string, QuotaState>();
  for (const { id, quota } of providers) {
    const row = quota ?? NO_QUOTA;
    const settings: QuotaSettings = {
      ...row,
      costPerThousand: row.costPerThousand === null ? null : Number(row.costPerThousand),
      monthlySpendLimit: row.monthlySpendLimit === null ? null : Number(row.monthlySpendLimit),
    };
    const at = (period: QuotaPeriod) =>
      quotaWindow(period, now, settings.resetTimezone, settings.monthlyResetDay);
    states.set(id, {
      windows: { hour: at('hour'), day: at('day'), month: at('month') },
      used: { hour: 0, day: 0, month: 0 },
      limits: effectiveLimits(settings, allowPaid),
      settings,
      ratePerSecond: row.ratePerSecond,
      refundOnFailure: row.refundOnFailure,
    });
  }
  const usage = await tx.providerUsage.findMany({
    where: {
      OR: [...states].flatMap(([providerId, { windows }]) =>
        QUOTA_PERIODS.map((period) => ({
          providerId,
          period,
          periodStart: windows[period].start,
        })),
      ),
    },
  });
  for (const row of usage) {
    states.get(row.providerId)!.used[row.period] = Math.max(0, row.used + row.adjustment);
  }
  return states;
}

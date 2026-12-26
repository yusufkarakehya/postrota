import { Inject, Injectable } from '@nestjs/common';
import {
  loadQuotaStates,
  Prisma,
  type Database,
  type EmailPriority,
  type EmailStatus,
  type Tx,
} from '@postrota/database';
import {
  effectiveLimits,
  firstIdAt,
  quotaWindow,
  WORKER_TIMEOUT_MS,
  WORKERS_KEY,
} from '@postrota/shared';
import type { Redis } from 'ioredis';
import { DATABASE, REDIS } from '../infra/infra.module.js';
import type { StatsQuery } from './stats.dto.js';

const CACHE_SECONDS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const WAITING = ['queued', 'scheduled', 'deferred'] as const;

/** When the dashboard should warn. */
const QUOTA_WARNING = 0.8;
const MAX_QUEUE_AGE_MS = 10 * 60 * 1000;
const MAX_BOUNCE_RATE = 0.05;
const MIN_OUTCOMES = 100;

export type Alert =
  | {
      type: 'quota';
      level: 'warning' | 'critical';
      provider: { id: string; name: string };
      period: 'hour' | 'day' | 'month';
      used: number;
      limit: number;
    }
  | {
      type: 'provider_paused';
      level: 'critical';
      provider: { id: string; name: string };
      reason: string | null;
    }
  | { type: 'queue_delayed'; level: 'warning'; dueSince: string; count: number }
  | { type: 'no_worker'; level: 'critical' }
  | { type: 'bounce_rate'; level: 'warning'; rate: number };

type StatusCounts = Partial<Record<EmailStatus, number>>;

/** Rates only cover emails with a reported outcome. Null until there is one. */
export function rates(counts: StatusCounts) {
  const { delivered = 0, bounced = 0, complained = 0, failed = 0, rejected = 0 } = counts;
  // Someone who complains did get the email.
  const outcomes = delivered + complained + bounced;
  const sent = outcomes + (counts.accepted ?? 0);
  const finished = sent + failed + rejected;
  const share = (part: number, whole: number) => (whole === 0 ? null : part / whole);
  return {
    delivery: share(delivered + complained, outcomes),
    bounce: share(bounced, outcomes),
    complaint: share(complained, outcomes),
    /** Emails that some provider took. */
    success: share(sent, finished),
  };
}

@Injectable()
export class StatsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  stats(orgId: string, { days, timezone, projectId }: StatsQuery) {
    return this.cached(`stats:${orgId}:${projectId ?? 'all'}:${days}:${timezone}`, () =>
      this.db.withTenant(orgId, async (tx) => {
        const today = quotaWindow('day', new Date(), timezone).start;
        // Noon keeps the date right when a clock change makes a day longer or shorter.
        const noon = today.getTime() + DAY_MS / 2 - (days - 1) * DAY_MS;
        const from = quotaWindow('day', new Date(noon), timezone).start;
        const inRange = Prisma.sql`e."organizationId" = ${orgId}::uuid
          AND e.id >= ${firstIdAt(from)}::uuid
          ${projectId ? Prisma.sql`AND e."projectId" = ${projectId}::uuid` : Prisma.empty}`;

        const daily = await tx.$queryRaw<{ day: string; status: EmailStatus; count: number }[]>`
          SELECT to_char(e."createdAt" AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS day,
                 e.status, count(*)::int AS count
          FROM emails e WHERE ${inRange} GROUP BY 1, 2`;
        const byProject = await tx.$queryRaw<
          { id: string; name: string; total: number; failed: number }[]
        >`
          SELECT p.id, p.name, count(*)::int AS total,
                 count(*) FILTER (WHERE e.status IN ('failed', 'rejected', 'bounced'))::int AS failed
          FROM emails e JOIN projects p ON p.id = e."projectId"
          WHERE ${inRange} GROUP BY p.id ORDER BY total DESC LIMIT 20`;
        const byProvider = await tx.$queryRaw<
          { id: string; name: string; type: string; accepted: number; failed: number }[]
        >`
          SELECT p.id, p.name, p.type::text, count(*) FILTER (WHERE a.status = 'accepted')::int AS accepted,
                 count(*) FILTER (WHERE a.status IN ('failed', 'unknown'))::int AS failed
          FROM emails e JOIN email_attempts a ON a."emailId" = e.id
          JOIN providers p ON p.id = a."providerId"
          WHERE ${inRange} GROUP BY p.id ORDER BY accepted DESC, failed DESC LIMIT 20`;
        const failures = await tx.$queryRaw<{ reason: string; count: number }[]>`
          SELECT CASE WHEN e.status IN ('bounced', 'complained') THEN e.status::text
                 ELSE COALESCE(e."lastErrorCategory"::text, e.status::text) END AS reason,
                 count(*)::int AS count
          FROM emails e WHERE ${inRange}
            AND e.status IN ('failed', 'rejected', 'bounced', 'complained', 'unknown')
          GROUP BY 1 ORDER BY count DESC`;

        const totals: StatusCounts = {};
        const perDay = new Map<string, StatusCounts>();
        for (const { day, status, count } of daily) {
          totals[status] = (totals[status] ?? 0) + count;
          perDay.set(day, { ...perDay.get(day), [status]: count });
        }
        const total = Object.values(totals).reduce((sum, count) => sum + count, 0);
        return {
          from: from.toISOString(),
          total,
          totals,
          rates: rates(totals),
          series: daysFrom(from, days, timezone).map((day) => {
            const counts = perDay.get(day) ?? {};
            const sum = (...keys: EmailStatus[]) =>
              keys.reduce((result, key) => result + (counts[key] ?? 0), 0);
            return {
              day,
              total: Object.values(counts).reduce((result, count) => result + count, 0),
              accepted: sum('accepted', 'delivered', 'bounced', 'complained'),
              delivered: sum('delivered', 'complained'),
              failed: sum('failed', 'rejected', 'bounced'),
              successRate: rates(counts).success,
            };
          }),
          byProject,
          byProvider,
          failures,
        };
      }),
    );
  }

  overview(orgId: string, timezone: string) {
    return this.cached(`overview:${orgId}:${timezone}`, async () => {
      const now = new Date();
      const [workers, data] = await Promise.all([
        this.countWorkers(),
        this.db.withTenant(orgId, async (tx) => {
          const countSince = (date: Date | null) =>
            tx.email.count({
              where: { organizationId: orgId, ...(date && { id: { gte: firstIdAt(date) } }) },
            });
          const month = await this.countStatuses(tx, orgId, new Date(now.getTime() - 30 * DAY_MS));
          const providers = await tx.provider.findMany({
            where: { enabled: true },
            include: { quota: true, health: true },
            orderBy: { priority: 'asc' },
          });
          return {
            emails: {
              total: await countSince(null),
              today: await countSince(quotaWindow('day', now, timezone).start),
              thisMonth: await countSince(quotaWindow('month', now, timezone).start),
              last30Days: month,
            },
            providers,
            quotas: await loadQuotaStates(tx, providers, true, now),
            domains: {
              verified: await tx.domain.count({ where: { verifiedAt: { not: null } } }),
              total: await tx.domain.count(),
            },
            queue: await this.queue(tx, orgId, now),
          };
        }),
      ]);

      const { providers, quotas, queue, emails } = data;
      const alerts: Alert[] = [];
      const left = { day: 0, month: 0 };
      const unlimited = { day: false, month: false };
      for (const { id, name, health } of providers) {
        const { used, settings } = quotas.get(id)!;
        // The free allowance is what most projects can use, so that is what may run out.
        const limits = effectiveLimits(settings, false) ?? effectiveLimits(settings, true)!;
        const provider = { id, name };
        const isPaused = health?.circuitState === 'open' && (health.openedUntil ?? now) > now;
        if (isPaused) {
          const reason = health.lastErrorMessage;
          alerts.push({ type: 'provider_paused', level: 'critical', provider, reason });
        }
        for (const period of ['hour', 'day', 'month'] as const) {
          const limit = limits[period];
          if (limit !== null && limit > 0 && used[period] >= limit * QUOTA_WARNING) {
            const level = used[period] >= limit ? 'critical' : 'warning';
            alerts.push({ type: 'quota', level, provider, period, used: used[period], limit });
          }
        }
        for (const period of ['day', 'month'] as const) {
          const limit = limits[period];
          if (limit === null) unlimited[period] = true;
          else left[period] += Math.max(0, limit - used[period]);
        }
      }
      if (workers === 0) alerts.push({ type: 'no_worker', level: 'critical' });
      const { dueSince, due } = queue;
      if (dueSince && now.getTime() - dueSince.getTime() > MAX_QUEUE_AGE_MS) {
        const since = dueSince.toISOString();
        alerts.push({ type: 'queue_delayed', level: 'warning', dueSince: since, count: due });
      }
      const monthRates = rates(emails.last30Days);
      const { delivered = 0, bounced = 0 } = emails.last30Days;
      if (delivered + bounced >= MIN_OUTCOMES && (monthRates.bounce ?? 0) > MAX_BOUNCE_RATE) {
        alerts.push({ type: 'bounce_rate', level: 'warning', rate: monthRates.bounce! });
      }

      const isActive = ({ health }: (typeof providers)[number]) =>
        !health || health.circuitState === 'closed';
      return {
        emails,
        rates: monthRates,
        providers: { active: providers.filter(isActive).length, enabled: providers.length },
        domains: data.domains,
        queue: { waiting: queue.waiting, processing: queue.processing },
        workers,
        /** Null means that at least one provider has no limit. */
        remaining: {
          day: unlimited.day || providers.length === 0 ? null : left.day,
          month: unlimited.month || providers.length === 0 ? null : left.month,
        },
        alerts,
      };
    });
  }

  /** Not cached, because the queue page is opened to watch it move. */
  async queues(orgId: string) {
    const now = new Date();
    const [workers, data] = await Promise.all([
      this.countWorkers(),
      this.db.withTenant(orgId, async (tx) => {
        const rows = await tx.email.groupBy({
          by: ['priority', 'status'],
          where: { organizationId: orgId, status: { in: [...WAITING, 'processing', 'unknown'] } },
          _count: true,
        });
        const count = (priority: EmailPriority, status: EmailStatus) =>
          rows.find((row) => row.priority === priority && row.status === status)?._count ?? 0;
        return {
          queues: (['high', 'normal', 'bulk'] as const).map((priority) => ({
            priority,
            queued: count(priority, 'queued'),
            scheduled: count(priority, 'scheduled'),
            deferred: count(priority, 'deferred'),
            processing: count(priority, 'processing'),
            unknown: count(priority, 'unknown'),
          })),
          ...(await this.queue(tx, orgId, now)),
          pendingWebhooks: await tx.webhookDelivery.count({
            where: { organizationId: orgId, status: 'pending' },
          }),
          pendingProviderEvents: await tx.outboxEvent.count({
            where: { organizationId: orgId, type: 'provider.event' },
          }),
        };
      }),
    ]);
    return { workers, ...data };
  }

  async usage(
    orgId: string,
    project: { id: string; dailyQuota: number | null; monthlyQuota: number | null },
  ) {
    const now = new Date();
    const windows = { day: quotaWindow('day', now), month: quotaWindow('month', now) };
    const limits = { day: project.dailyQuota, month: project.monthlyQuota };
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.projectUsage.findMany({
        where: {
          projectId: project.id,
          OR: (['day', 'month'] as const).map((period) => ({
            period,
            periodStart: windows[period].start,
          })),
        },
      }),
    );
    return {
      data: (['day', 'month'] as const).map((period) => ({
        period,
        used: rows.find((row) => row.period === period)?.used ?? 0,
        limit: limits[period],
        resetsAt: windows[period].end,
      })),
    };
  }

  private async countStatuses(tx: Tx, organizationId: string, since: Date): Promise<StatusCounts> {
    const rows = await tx.email.groupBy({
      by: ['status'],
      where: { organizationId, id: { gte: firstIdAt(since) } },
      _count: true,
    });
    return Object.fromEntries(rows.map(({ status, _count }) => [status, _count]));
  }

  private async queue(tx: Tx, organizationId: string, now: Date) {
    const waiting = { organizationId, status: { in: [...WAITING] } };
    const due = { ...waiting, nextActionAt: { lte: now } };
    const oldest = await tx.email.aggregate({ where: due, _min: { nextActionAt: true } });
    return {
      waiting: await tx.email.count({ where: waiting }),
      processing: await tx.email.count({ where: { organizationId, status: 'processing' } }),
      due: await tx.email.count({ where: due }),
      dueSince: oldest._min.nextActionAt,
    };
  }

  private countWorkers(): Promise<number> {
    return this.redis.zcount(WORKERS_KEY, Date.now() - WORKER_TIMEOUT_MS, '+inf');
  }

  private async cached<T>(name: string, load: () => Promise<T>): Promise<T> {
    const key = `postrota:cache:${name}`;
    const hit = await this.redis.get(key).catch(() => null);
    if (hit) return JSON.parse(hit) as T;
    const value = await load();
    await this.redis.set(key, JSON.stringify(value), 'EX', CACHE_SECONDS).catch(() => undefined);
    return value;
  }
}

/** Every date in the range, so days without emails show up as zero. */
function daysFrom(from: Date, count: number, timeZone: string): string[] {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' });
  return Array.from({ length: count }, (_, i) =>
    format.format(new Date(from.getTime() + DAY_MS / 2 + i * DAY_MS)),
  );
}

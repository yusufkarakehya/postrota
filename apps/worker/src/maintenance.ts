import type { Database } from '@postrota/database';
import { ProviderError } from '@postrota/email-providers';
import { DISMISSED } from '@postrota/shared';
import type { Logger } from 'pino';
import type { Config } from './config.js';
import { recordProviderFailure } from './health.js';
import { canRepeat, deferEmail, retryDelaySeconds } from './processor.js';
import type { EmailQueues } from './queues.js';

const BATCH = 100;
const OVERDUE_MS = 60_000;

/**
 * Settles emails whose worker disappeared while sending. Whether the provider got the email is
 * unknown, so only a provider that ignores repeated requests is asked again.
 */
export async function recoverAbandoned(
  db: Database,
  config: Config,
  logger: Logger,
): Promise<number> {
  const abandoned = await db.withSystem((tx) =>
    tx.email.findMany({
      where: { status: 'processing', nextActionAt: { lt: new Date() } },
      select: { id: true, organizationId: true },
      take: BATCH,
    }),
  );
  for (const { id, organizationId } of abandoned) {
    await db.withTenant(organizationId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM emails WHERE id = ${id}::uuid FOR UPDATE`;
      const email = await tx.email.findUnique({ where: { id } });
      if (
        email?.status !== 'processing' ||
        !email.nextActionAt ||
        email.nextActionAt > new Date()
      ) {
        return;
      }
      const attempts = await tx.emailAttempt.findMany({
        where: { emailId: id },
        orderBy: { number: 'desc' },
        include: { provider: true },
      });
      const attempt = attempts[0];
      if (!attempt) throw new Error(`Email ${id} is processing without an attempt`);
      const firstTriedAt =
        attempts.find(
          ({ errorCategory, errorCode }) =>
            errorCategory === 'unknown_outcome' && errorCode !== DISMISSED,
        )?.startedAt ?? attempt.startedAt;
      const error = {
        errorCategory: 'unknown_outcome',
        errorCode: 'worker_lost',
        errorMessage: 'The worker stopped before the provider answered',
      } as const;
      await tx.emailAttempt.update({
        where: { id: attempt.id },
        data: { status: 'unknown', finishedAt: new Date(), ...error },
      });
      await tx.email.update({
        where: { id },
        data: { lastErrorCategory: error.errorCategory, lastErrorMessage: error.errorMessage },
      });
      if (
        attempt.provider &&
        canRepeat(attempt.provider.type, firstTriedAt) &&
        email.attemptCount < config.MAX_ATTEMPTS
      ) {
        const delay = retryDelaySeconds(email.attemptCount, config);
        await deferEmail(tx, email, new Date(Date.now() + delay * 1000));
      } else {
        await tx.email.update({ where: { id }, data: { status: 'unknown', nextActionAt: null } });
      }
      if (attempt.provider) {
        // Ends a circuit breaker test that the lost worker had started.
        const failure = new ProviderError('unknown_outcome', error.errorMessage, error.errorCode);
        await recordProviderFailure(tx, attempt.provider, failure, config);
      }
      logger.warn({ emailId: id, attempt: attempt.number }, 'Recovered an abandoned email');
    });
  }
  return abandoned.length;
}

/** Queues overdue emails again, in case Redis lost its data. Has no effect if the job exists. */
export async function requeueOverdue(db: Database, queues: EmailQueues): Promise<void> {
  const overdue = await db.withSystem((tx) =>
    tx.email.findMany({
      where: {
        status: { in: ['queued', 'scheduled', 'deferred'] },
        nextActionAt: { lt: new Date(Date.now() - OVERDUE_MS) },
      },
      orderBy: { nextActionAt: 'asc' },
      select: { id: true, organizationId: true, priority: true, nextActionAt: true },
      take: 1000,
    }),
  );
  await queues.add(
    overdue.map(({ id, organizationId, priority, nextActionAt }) => ({
      emailId: id,
      organizationId,
      priority,
      dueAt: nextActionAt!.getTime(),
    })),
  );
}

const PURGE_BATCH = 5000;

export async function purgeExpired(db: Database, config: Config): Promise<void> {
  let purged: number;
  do {
    purged = await purgeContent(db, config);
  } while (purged === PURGE_BATCH);
  await db.withSystem(async (tx) => {
    const expired = { where: { expiresAt: { lt: new Date() } } };
    await tx.refreshToken.deleteMany(expired);
    await tx.loginCode.deleteMany(expired);
    await tx.trustedDevice.deleteMany(expired);
    const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await tx.invitation.deleteMany({ where: { expiresAt: { lt: monthAgo } } });
    await tx.webhookDelivery.deleteMany({
      where: { status: { not: 'pending' }, createdAt: { lt: monthAgo } },
    });
    await tx.providerUsage.deleteMany({ where: { period: 'hour', periodStart: { lt: monthAgo } } });
  });
}

/** Deletes one batch of old bodies and attachments. The rest of the email stays. */
function purgeContent(db: Database, config: Config): Promise<number> {
  return db.withSystem(async (tx) => {
    const [result] = await tx.$queryRaw<{ count: number }[]>`
      WITH purged AS (UPDATE emails
      SET "contentKeyVersion" = NULL, "contentCiphertext" = NULL, "bodyPurgedAt" = now() WHERE id IN (
        SELECT e.id FROM emails e JOIN projects p ON p.id = e."projectId"
        WHERE e."bodyPurgedAt" IS NULL AND e."nextActionAt" IS NULL
          AND e."createdAt" <= now() - make_interval(days =>
            COALESCE(p."bodyRetentionDays", ${config.BODY_RETENTION_DAYS}::int))
        LIMIT ${PURGE_BATCH}) RETURNING id),
      files AS (DELETE FROM email_attachments WHERE "emailId" IN (SELECT id FROM purged))
      SELECT count(*)::int AS count FROM purged`;
    return result!.count;
  });
}

import { createHash } from 'node:crypto';
import type { Database, Email, EmailStatus, Tx } from '@postrota/database';
import type { ProviderEvent } from '@postrota/email-providers';
import type { Logger } from 'pino';
import { recordEvent } from './events.js';
import { suppress } from './suppression.js';

const BATCH = 100;
/** An event can arrive before the worker has stored the provider's message id. */
const GIVE_UP_MS = 60 * 60 * 1000;

/** The status after an event, or null when the event may not change it. Never goes backwards. */
export function nextStatus(
  current: EmailStatus,
  type: ProviderEvent['type'],
  recipientCount: number,
): EmailStatus | null {
  const open: EmailStatus[] = ['processing', 'unknown', 'accepted'];
  switch (type) {
    case 'accepted':
      return current === 'unknown' ? 'accepted' : null;
    case 'delivered':
      return open.includes(current) ? 'delivered' : null;
    case 'bounced':
      // With several recipients, one bounce does not undo the delivery to the others.
      return open.includes(current) || (current === 'delivered' && recipientCount === 1)
        ? 'bounced'
        : null;
    case 'failed':
      return open.includes(current) ? 'failed' : null;
    case 'complained':
      return open.includes(current) || current === 'delivered' ? 'complained' : null;
    case 'deferred':
    case 'opened':
    case 'clicked':
      return null;
  }
}

async function findEmail(tx: Tx, providerId: string, event: ProviderEvent): Promise<Email | null> {
  const { providerMessageId, emailId } = event;
  const attempt = await tx.emailAttempt.findFirst({
    where: {
      providerId,
      OR: [
        // Our own Message-ID also finds an attempt that never got an answer.
        ...(providerMessageId
          ? [{ providerMessageId }, { email: { messageId: providerMessageId } }]
          : []),
        ...(emailId ? [{ emailId }] : []),
      ],
    },
    include: { email: true },
    orderBy: { number: 'desc' },
  });
  return attempt?.email ?? null;
}

/** Returns false when the email is not known yet. */
export async function applyProviderEvent(
  tx: Tx,
  providerId: string,
  event: ProviderEvent,
): Promise<boolean> {
  const found = await findEmail(tx, providerId, event);
  if (!found) return false;
  await tx.$queryRaw`SELECT 1 FROM emails WHERE id = ${found.id}::uuid FOR UPDATE`;
  const email = await tx.email.findUniqueOrThrow({ where: { id: found.id } });

  const { type, recipient, reason, eventId } = event;
  const occurredAt = new Date(event.occurredAt);
  const identity =
    eventId ?? JSON.stringify([event.providerMessageId, type, recipient, occurredAt]);
  const isNew = await recordEvent(tx, email, {
    type,
    dedupeKey: `${providerId}:${createHash('sha256').update(identity).digest('hex')}`,
    recipient,
    occurredAt,
    ...(reason && { data: { reason } }),
  });
  if (!isNew) return true;

  const recipientCount = email.to.length + email.cc.length + email.bcc.length;
  const status = nextStatus(email.status, type, recipientCount);
  if (status) {
    await tx.email.update({
      where: { id: email.id },
      data: {
        status,
        nextActionAt: null,
        ...(!email.acceptedAt && status !== 'failed' && { acceptedAt: occurredAt }),
        ...(status === 'delivered' && {
          deliveredAt: occurredAt,
          lastErrorCategory: null,
          lastErrorMessage: null,
        }),
        ...((status === 'bounced' || status === 'failed') && {
          lastErrorCategory: event.permanent ? 'invalid_recipient' : 'permanent',
          lastErrorMessage: reason?.slice(0, 500) ?? `The provider reported: ${type}`,
        }),
      },
    });
  }
  if (recipient && type === 'complained') {
    await suppress(tx, email.organizationId, recipient, 'complaint', reason ?? '');
  } else if (recipient && type === 'bounced' && event.permanent) {
    await suppress(tx, email.organizationId, recipient, 'hard_bounce', reason ?? '');
  }
  return true;
}

/** Works through stored provider events. Several workers can do this at the same time. */
export async function processProviderEvents(db: Database, logger: Logger): Promise<boolean> {
  const rows = await db.withSystem((tx) =>
    tx.outboxEvent.findMany({
      where: { type: 'provider.event', availableAt: { lte: new Date() } },
      orderBy: { availableAt: 'asc' },
      select: { id: true, organizationId: true },
      take: BATCH,
    }),
  );
  for (const { id, organizationId } of rows) {
    try {
      await settleEvent(db, id, organizationId, logger);
    } catch (error) {
      // One bad event must not hold up the others.
      logger.error({ err: error, eventId: id }, 'Provider event failed');
      const availableAt = new Date(Date.now() + 60_000);
      await db.withTenant(organizationId, (tx) =>
        tx.outboxEvent.updateMany({ where: { id }, data: { availableAt } }),
      );
    }
  }
  return rows.length === BATCH;
}

function settleEvent(
  db: Database,
  id: string,
  organizationId: string,
  logger: Logger,
): Promise<void> {
  return db.withTenant(organizationId, async (tx) => {
    const [locked] = await tx.$queryRaw<
      { aggregateId: string; payload: ProviderEvent; createdAt: Date }[]
    >`SELECT "aggregateId", payload, "createdAt" FROM outbox_events
      WHERE id = ${id}::uuid AND "availableAt" <= now() FOR UPDATE SKIP LOCKED`;
    if (!locked) return;
    if (!(await applyProviderEvent(tx, locked.aggregateId, locked.payload))) {
      const age = Date.now() - locked.createdAt.getTime();
      if (age < GIVE_UP_MS) {
        const availableAt = new Date(Date.now() + Math.max(2000, age));
        await tx.outboxEvent.update({ where: { id }, data: { availableAt } });
        return;
      }
      logger.warn({ providerId: locked.aggregateId }, 'Dropped an event of an unknown email');
    }
    await tx.outboxEvent.delete({ where: { id } });
  });
}

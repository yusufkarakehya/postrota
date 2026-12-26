import { randomUUID } from 'node:crypto';
import type { Email, EmailEventType, Prisma, Tx } from '@postrota/database';

export interface NewEvent {
  type: EmailEventType;
  /** Makes repeated reports of the same event harmless. */
  dedupeKey: string;
  recipient?: string | null;
  occurredAt?: Date;
  data?: Prisma.InputJsonObject;
}

type EventEmail = Pick<Email, 'id' | 'organizationId' | 'projectId' | 'tags' | 'metadata'>;

/** Stores an event and queues it for the webhooks of the project. False when it is a repeat. */
export async function recordEvent(tx: Tx, email: EventEmail, event: NewEvent): Promise<boolean> {
  const { organizationId, projectId, id: emailId } = email;
  const { type, dedupeKey, recipient = null, occurredAt = new Date(), data } = event;
  const [created] = await tx.emailEvent.createManyAndReturn({
    data: [
      { organizationId, emailId, type, recipient, dedupeKey, occurredAt, ...(data && { data }) },
    ],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!created) return false;

  const name = `email.${type}`;
  const webhooks = await tx.webhook.findMany({
    where: { projectId, enabled: true, events: { has: name } },
    select: { id: true },
  });
  if (webhooks.length > 0) {
    const payload = {
      type: name,
      createdAt: occurredAt.toISOString(),
      data: { emailId, recipient, tags: email.tags, metadata: email.metadata, ...data },
    };
    await tx.webhookDelivery.createMany({
      data: webhooks.map(({ id: webhookId }) => ({
        id: randomUUID(),
        organizationId,
        webhookId,
        eventId: created.id,
        payload,
        nextAttemptAt: new Date(),
      })),
    });
  }
  return true;
}

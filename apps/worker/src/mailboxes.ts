import type { Database, Tx } from '@postrota/database';
import {
  PROVIDER_TYPES,
  providerDefinition,
  type MailboxPosition,
  type OpenProvider,
  type ProviderEvent,
} from '@postrota/email-providers';
import type { Logger } from 'pino';
import { applyProviderEvent } from './provider-events.js';

const MAX_ROUNDS = 10;

/** Reads the mailboxes with returned emails, for providers that report nothing by themselves. */
export async function readMailboxes(
  db: Database,
  open: OpenProvider,
  intervalSeconds: number,
  logger: Logger,
): Promise<void> {
  const providers = await db.withSystem((tx) =>
    tx.provider.findMany({
      where: { type: { in: PROVIDER_TYPES } },
      include: { credential: true },
    }),
  );
  const readable = providers.filter(({ type, config }) =>
    providerDefinition(type).hasMailbox(config),
  );
  // At the same time, so that one server that does not answer holds up no other.
  await Promise.all(
    readable.map(async (provider) => {
      const { id, organizationId } = provider;
      const save = (data: { uidValidity?: string; lastUid?: bigint; lastError: string | null }) =>
        db.withTenant(organizationId, (tx) =>
          tx.providerMailbox.updateMany({ where: { providerId: id }, data }),
        );
      try {
        const claimed = await claim(db, organizationId, id, intervalSeconds);
        if (!claimed) return;
        let { position } = claimed;
        for (let round = 0; round < MAX_ROUNDS; round++) {
          const result = await open(provider).readBounces?.(position);
          if (!result) return;
          for (const event of result.events) {
            await db.withTenant(organizationId, (tx) => applyBounce(tx, id, event));
          }
          // Last, so that a crash repeats events instead of losing them.
          ({ position } = result);
          const { uidValidity, lastUid } = result.position;
          await save({ uidValidity, lastUid: BigInt(lastUid), lastError: null });
          if (!result.hasMore) return;
        }
      } catch (error) {
        logger.warn({ err: error, providerId: id }, 'Mailbox could not be read');
        await save({ lastError: (error as Error).message.slice(0, 500) });
      }
    }),
  );
}

/** Null when another worker has just read this mailbox. */
async function claim(
  db: Database,
  organizationId: string,
  providerId: string,
  intervalSeconds: number,
): Promise<{ position: MailboxPosition | null } | null> {
  const [row] = await db.withTenant(
    organizationId,
    (tx) =>
      tx.$queryRaw<{ uidValidity: string | null; lastUid: bigint }[]>`
      INSERT INTO provider_mailboxes AS m ("providerId", "organizationId", "checkedAt")
      VALUES (${providerId}::uuid, ${organizationId}::uuid, now())
      ON CONFLICT ("providerId") DO UPDATE SET "checkedAt" = now()
      WHERE m."checkedAt" <= now() - make_interval(secs => ${intervalSeconds}::float8)
      RETURNING m."uidValidity", m."lastUid"`,
  );
  if (!row) return null;
  const { uidValidity, lastUid } = row;
  return { position: uidValidity === null ? null : { uidValidity, lastUid: Number(lastUid) } };
}

/**
 * Anyone can write to a mailbox. A report counts only when it knows the Message-ID, and it can
 * block only an address that really got the email.
 */
async function applyBounce(tx: Tx, providerId: string, event: ProviderEvent): Promise<void> {
  const email = await tx.email.findUnique({ where: { messageId: event.providerMessageId! } });
  if (!email) return;
  const recipients = [...email.to, ...email.cc, ...email.bcc];
  const reported = event.recipient?.toLowerCase();
  const recipient =
    recipients.find((address) => address.toLowerCase() === reported) ??
    // A forwarded email comes back with an address that we have never seen.
    (recipients.length === 1 ? recipients[0]! : null);
  await applyProviderEvent(tx, providerId, { ...event, recipient });
}

import type { Database } from '@postrota/database';
import { postPinned } from '@postrota/email-providers';
import { signWebhook, webhookContext, type Keyring } from '@postrota/shared';
import type { Logger } from 'pino';
import type { Config } from './config.js';
import { webhooksTotal } from './metrics.js';

const BATCH = 20;
const TIMEOUT_MS = 10_000;
const LEASE_MS = 60_000;
const MAX_DELAY_SECONDS = 6 * 60 * 60;

interface DueDelivery {
  id: string;
  webhookId: string;
  organizationId: string;
  eventId: string;
  payload: object;
  attemptCount: number;
}

/** Delivers project webhooks at least once. Receivers can tell repeats apart by `webhook-id`. */
export async function deliverWebhooks(
  db: Database,
  keyring: Keyring,
  config: Config,
  logger: Logger,
): Promise<boolean> {
  const leaseEnd = new Date(Date.now() + LEASE_MS);
  const due = await db.withSystem(
    (tx) => tx.$queryRaw<DueDelivery[]>`
      UPDATE webhook_deliveries SET "nextAttemptAt" = ${leaseEnd}, "attemptCount" = "attemptCount" + 1
      WHERE id IN (
        SELECT id FROM webhook_deliveries
        WHERE status = 'pending' AND "nextAttemptAt" <= now()
        ORDER BY "nextAttemptAt" LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
      RETURNING id, "webhookId", "organizationId", "eventId", payload, "attemptCount"`,
  );
  await Promise.all(
    due.map(async (delivery) => {
      const { id, organizationId, attemptCount } = delivery;
      const webhook = await db.withTenant(organizationId, (tx) =>
        tx.webhook.findUnique({ where: { id: delivery.webhookId } }),
      );
      if (!webhook) return;
      let status: number | null = null;
      let lastError: string | null = null;
      if (!webhook.enabled) {
        lastError = 'The webhook was disabled';
      } else {
        try {
          const secret = keyring.decrypt(
            { keyVersion: webhook.secretKeyVersion, ciphertext: webhook.secretCiphertext },
            webhookContext(webhook.id),
          ) as string;
          const body = JSON.stringify({ id: delivery.eventId, ...delivery.payload });
          const response = await postPinned(webhook.url, {
            body,
            headers: signWebhook(secret, delivery.eventId, body),
            timeoutMs: TIMEOUT_MS,
            allowPrivateNetwork: config.ALLOW_PRIVATE_WEBHOOKS,
          });
          status = response.status;
          if (status < 200 || status > 299) lastError = `HTTP ${status}`;
        } catch (error) {
          lastError = (error as Error).message.slice(0, 300);
        }
      }
      const givesUp = !webhook.enabled || attemptCount >= config.WEBHOOK_MAX_ATTEMPTS;
      const delay = Math.min(MAX_DELAY_SECONDS, 10 * 3 ** (attemptCount - 1));
      await db.withTenant(organizationId, (tx) =>
        // A slower worker whose lease ran out must not overwrite a success.
        tx.webhookDelivery.updateMany({
          where: { id, status: 'pending' },
          data:
            lastError === null
              ? {
                  status: 'succeeded',
                  responseStatus: status,
                  lastError: null,
                  deliveredAt: new Date(),
                  nextAttemptAt: null,
                }
              : {
                  status: givesUp ? 'failed' : 'pending',
                  responseStatus: status,
                  lastError,
                  nextAttemptAt: givesUp
                    ? null
                    : new Date(Date.now() + delay * 1000 * (0.8 + Math.random() * 0.4)),
                },
        }),
      );
      webhooksTotal.inc({ result: lastError === null ? 'succeeded' : 'failed' });
      if (lastError) logger.warn({ webhookId: webhook.id, status, lastError }, 'Webhook failed');
    }),
  );
  return due.length === BATCH;
}

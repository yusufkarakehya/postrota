import { createHmac, randomBytes } from 'node:crypto';

/** Binds the encrypted secret to its webhook. */
export const webhookContext = (webhookId: string) => `webhook:${webhookId}`;

export const generateWebhookSecret = () => `whsec_${randomBytes(32).toString('base64')}`;

/** Headers of https://www.standardwebhooks.com, which receivers can check with ready libraries. */
export function signWebhook(
  secret: string,
  id: string,
  body: string,
  now = new Date(),
): Record<string, string> {
  const timestamp = Math.floor(now.getTime() / 1000).toString();
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return {
    'webhook-id': id,
    'webhook-timestamp': timestamp,
    'webhook-signature': `v1,${signature}`,
  };
}

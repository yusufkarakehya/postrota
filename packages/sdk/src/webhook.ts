import { createHmac, timingSafeEqual } from 'node:crypto';

export interface WebhookEvent {
  id: string;
  type: string;
  createdAt: string;
  data: Record<string, unknown>;
}

const TOLERANCE_SECONDS = 5 * 60;

/**
 * Checks that a webhook came from Postrota and was not changed, and returns its content.
 * `body` must be the exact text of the request, before any JSON parsing.
 */
export function verifyWebhook(
  body: string,
  headers: Record<string, string | string[] | undefined>,
  secret: string,
): WebhookEvent {
  const read = (name: string) => {
    const value = headers[name];
    if (typeof value !== 'string') throw new Error(`Webhook header ${name} is missing`);
    return value;
  };
  const id = read('webhook-id');
  const timestamp = read('webhook-timestamp');
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!(age <= TOLERANCE_SECONDS)) throw new Error('Webhook timestamp is too old');
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest();
  const isValid = read('webhook-signature')
    .split(' ')
    .filter((part) => part.startsWith('v1,'))
    .map((part) => Buffer.from(part.slice(3), 'base64'))
    .some((actual) => actual.length === expected.length && timingSafeEqual(actual, expected));
  if (!isValid) throw new Error('Webhook signature is wrong');
  return JSON.parse(body) as WebhookEvent;
}

import { createHmac, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import { InvalidWebhookError, type WebhookRequest } from './types.js';

type Headers = WebhookRequest['headers'];
const TOLERANCE_SECONDS = 5 * 60;

const sameText = (a: string, b: string): boolean => {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
};

/** https://www.standardwebhooks.com, which Svix (and so Resend) uses with its own header names. */
export function verifyStandardWebhook(
  prefix: 'svix' | 'webhook',
  headers: Headers,
  body: string,
  secret: string,
  now = Date.now(),
): void {
  const id = headers[`${prefix}-id`];
  const timestamp = headers[`${prefix}-timestamp`];
  const signatures = headers[`${prefix}-signature`];
  if (!id || !timestamp || !signatures) throw new InvalidWebhookError('Signature is missing');
  if (!(Math.abs(now / 1000 - Number(timestamp)) <= TOLERANCE_SECONDS)) {
    throw new InvalidWebhookError('Signature is too old');
  }
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  if (!signatures.split(' ').some((item) => sameText(item, `v1,${expected}`))) {
    throw new InvalidWebhookError('Signature does not match');
  }
}

export function verifyHexHmac(signature: string | undefined, body: string, secret: string): void {
  const expected = createHmac('sha256', secret).update(body).digest('hex');
  if (!signature || !sameText(signature, expected)) {
    throw new InvalidWebhookError('Signature does not match');
  }
}

/** For providers that do not sign: a bearer token, or the password of basic authentication. */
export function verifyToken(headers: Headers, secret: string): void {
  const [scheme = '', value = ''] = (headers.authorization ?? '').split(' ');
  const token =
    scheme.toLowerCase() === 'basic'
      ? Buffer.from(value, 'base64').toString('utf8').split(':').slice(1).join(':')
      : value;
  if (!sameText(token, secret)) throw new InvalidWebhookError('Token does not match');
}

/**
 * Refuses a recorded request that is sent again much later. `timestamp` is in seconds and has to be
 * part of what is signed.
 */
export function verifyAge(timestamp: string, maxHours: number, now = Date.now()): void {
  const ageSeconds = now / 1000 - Number(timestamp);
  if (!timestamp || !(ageSeconds <= maxHours * 3600 && ageSeconds >= -TOLERANCE_SECONDS)) {
    throw new InvalidWebhookError('Signature is too old');
  }
}

/** Accepts PEM or the bare base64 that dashboards show. */
export function parsePublicKey(text: string): KeyObject {
  try {
    return text.includes('BEGIN')
      ? createPublicKey(text)
      : createPublicKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'spki' });
  } catch {
    throw new InvalidWebhookError('The public key is not valid');
  }
}

export function verifyPublicKeySignature(
  signature: string | undefined,
  data: string,
  key: KeyObject,
  algorithm = 'sha256',
): void {
  if (!signature || !verify(algorithm, Buffer.from(data), key, Buffer.from(signature, 'base64'))) {
    throw new InvalidWebhookError('Signature does not match');
  }
}

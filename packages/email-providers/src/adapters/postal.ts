import { z } from 'zod';
import { asRecord, requestJson, stringOrNull } from '../http.js';
import { ProviderError, type ErrorCategory, type ProviderEvent } from '../types.js';
import { parsePublicKey, verifyPublicKeySignature } from '../webhook.js';
import {
  apiKeyCredentials,
  base64,
  defineProvider,
  formatAddress,
  type ProviderContext,
} from './define.js';

// https://apiv1.postalserver.io and https://github.com/postalserver/postal, app/controllers/legacy_api
const config = z.strictObject({
  /** Address of your own Postal server. */
  url: z
    .url({ protocol: /^https?$/ })
    .refine((value) => new URL(value).pathname === '/', 'Must not contain a path')
    .transform((value) => new URL(value).origin),
});

const CATEGORIES: Record<string, ErrorCategory> = {
  AccessDenied: 'authentication',
  InvalidServerAPIKey: 'authentication',
  ServerSuspended: 'authentication',
  UnauthenticatedFromAddress: 'domain_verification',
  FromAddressMissing: 'invalid_sender',
  NoRecipients: 'invalid_recipient',
};

const EVENTS: Record<string, ProviderEvent['type']> = {
  MessageSent: 'delivered',
  MessageDelayed: 'deferred',
  MessageDeliveryFailed: 'bounced',
  MessageHeld: 'failed',
  MessageBounced: 'bounced',
  MessageLoaded: 'opened',
  MessageLinkClicked: 'clicked',
};

export function parsePostalEvent(input: unknown): ProviderEvent[] {
  const event = asRecord(input);
  const name = String(event.event);
  const type = EVENTS[name];
  if (!type) return [];
  const payload = asRecord(event.payload);
  const message = asRecord(payload.message ?? payload.original_message);
  return [
    {
      type,
      providerMessageId: stringOrNull(message.message_id),
      emailId: stringOrNull(message.tag),
      eventId: stringOrNull(event.uuid),
      recipient: stringOrNull(message.to),
      occurredAt: new Date(Number(event.timestamp) * 1000).toISOString(),
      // Postal only reports a failure after it has stopped trying.
      permanent: name === 'MessageDeliveryFailed' && /\b5\d\d\b/.test(String(payload.output)),
      reason: stringOrNull(payload.details),
    },
  ];
}

export const postal = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config,
  credentials: apiKeyCredentials,
  webhook: {
    secret: 'provided',
    receive({ headers, body }, secret) {
      verifyPublicKeySignature(headers['x-postal-signature-256'], body, parsePublicKey(secret));
      return parsePostalEvent(JSON.parse(body));
    },
  },
  create({
    config: { url },
    credentials,
    options,
  }: ProviderContext<z.output<typeof config>, { apiKey: string }>) {
    return {
      async send(message) {
        if (!url.startsWith('https:') && !options.allowPrivateNetwork) {
          throw new ProviderError('permanent', 'Postal must be reached over https', 'insecure_url');
        }
        const { body } = await requestJson(
          {
            method: 'POST',
            url: `${url}/api/v1/send/message`,
            headers: { 'X-Server-API-Key': credentials.apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              to: message.to,
              cc: message.cc,
              bcc: message.bcc,
              from: formatAddress(message.from),
              ...(message.replyTo.length > 0 && { reply_to: message.replyTo.join(', ') }),
              subject: message.subject,
              ...(message.text !== undefined && { plain_body: message.text }),
              ...(message.html !== undefined && { html_body: message.html }),
              headers: message.headers,
              tag: message.idempotencyKey,
              ...(message.attachments && {
                attachments: message.attachments.map((file) => ({
                  name: file.filename,
                  content_type: file.contentType,
                  data: base64(file.content),
                })),
              }),
            }),
            timeoutMs: options.timeoutMs,
            allowPrivateNetwork: options.allowPrivateNetwork,
          },
          () => null,
        );
        const data = asRecord(body.data);
        // Every answer has status 200, the real result is in the body.
        if (body.status !== 'success') {
          const code = stringOrNull(data.code);
          throw new ProviderError(
            CATEGORIES[code ?? ''] ?? (body.status ? 'permanent' : 'unknown_outcome'),
            stringOrNull(data.message) ?? 'Postal gave an unexpected answer',
            code,
          );
        }
        return { providerMessageId: stringOrNull(data.message_id), rejectedRecipients: [] };
      },
      // The API of Postal has no read-only operation. A test email is the only real check.
      verifyConnection: () => Promise.resolve('unsupported'),
    };
  },
});

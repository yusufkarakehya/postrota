import { z } from 'zod';
import { asList, asRecord, requestJson, stringOrNull } from '../http.js';
import type { ProviderEvent } from '../types.js';
import { verifyHexHmac } from '../webhook.js';
import {
  apiKeyCredentials,
  base64,
  defineProvider,
  EMAIL_ID_FIELD,
  recipientObjects as recipients,
  type ProviderContext,
} from './define.js';

// https://docs.mailtrap.io/developers/email-sending
const config = z.strictObject({
  stream: z.enum(['transactional', 'bulk']).default('transactional'),
});

const EVENTS: Record<string, ProviderEvent['type']> = {
  delivery: 'delivered',
  'soft bounce': 'deferred',
  bounce: 'bounced',
  suspension: 'failed',
  reject: 'failed',
  open: 'opened',
  click: 'clicked',
  spam: 'complained',
};

export function parseMailtrapEvents(body: string): ProviderEvent[] {
  // Either one object with an "events" list, or one JSON object per line.
  const lines = body.trim().split('\n');
  const parsed = lines.length > 1 && lines[0]!.trim().endsWith('}') ? lines : [body];
  const events = parsed.flatMap((text) => {
    const value = asRecord(JSON.parse(text));
    return Array.isArray(value.events) ? (value.events as unknown[]) : [value];
  });
  return events.map(asRecord).flatMap((event) => {
    const type = EVENTS[String(event.event)];
    if (!type) return [];
    return {
      type,
      providerMessageId: stringOrNull(event.message_id),
      emailId: stringOrNull(asRecord(event.custom_variables)[EMAIL_ID_FIELD]),
      eventId: stringOrNull(event.event_id),
      recipient: stringOrNull(event.email),
      occurredAt: new Date(Number(event.timestamp) * 1000).toISOString(),
      permanent: type === 'bounced',
      reason: stringOrNull(event.response) ?? stringOrNull(event.reason),
    };
  });
}

export const mailtrap = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config,
  credentials: apiKeyCredentials,
  webhook: {
    secret: 'provided',
    receive({ headers, body }, secret) {
      verifyHexHmac(headers['mailtrap-signature'], body, secret);
      return parseMailtrapEvents(body);
    },
  },
  create({
    config: { stream },
    credentials,
    options,
  }: ProviderContext<z.infer<typeof config>, { apiKey: string }>) {
    const host = stream === 'bulk' ? 'bulk.api.mailtrap.io' : 'send.api.mailtrap.io';
    return {
      async send(message) {
        const [replyTo] = message.replyTo;
        const { body } = await requestJson(
          {
            method: 'POST',
            url: `https://${host}/api/send`,
            headers: {
              Authorization: `Bearer ${credentials.apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: message.from,
              to: recipients(message.to),
              ...(message.cc.length > 0 && { cc: recipients(message.cc) }),
              ...(message.bcc.length > 0 && { bcc: recipients(message.bcc) }),
              ...(replyTo && { reply_to: { email: replyTo } }),
              subject: message.subject,
              ...(message.text !== undefined && { text: message.text }),
              ...(message.html !== undefined && { html: message.html }),
              headers: message.headers,
              custom_variables: { [EMAIL_ID_FIELD]: message.idempotencyKey },
              ...(message.attachments && {
                attachments: message.attachments.map((file) => ({
                  filename: file.filename,
                  type: file.contentType,
                  content: base64(file.content),
                  disposition: file.contentId ? 'inline' : 'attachment',
                  ...(file.contentId && { content_id: file.contentId }),
                })),
              }),
            }),
            timeoutMs: options.timeoutMs,
          },
          () => null,
        );
        return {
          providerMessageId: stringOrNull(asList(body.message_ids)[0]),
          rejectedRecipients: [],
        };
      },
      // A sending token has no read-only operation. A test email is the only real check.
      verifyConnection: () => Promise.resolve('unsupported'),
    };
  },
});

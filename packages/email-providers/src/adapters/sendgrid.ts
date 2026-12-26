import { z } from 'zod';
import { asList, asRecord, requestJson, stringOrNull, type HttpFailure } from '../http.js';
import type { ErrorCategory, ProviderEvent } from '../types.js';
import { parsePublicKey, verifyAge, verifyPublicKeySignature } from '../webhook.js';
import {
  apiKeyCredentials,
  base64,
  defineProvider,
  EMAIL_ID_FIELD,
  recipientObjects as recipients,
  type ProviderContext,
} from './define.js';

// https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send
const HOSTS = { global: 'api.sendgrid.com', eu: 'api.eu.sendgrid.com' } as const;
const config = z.strictObject({ region: z.enum(['global', 'eu']).default('global') });

/** Errors name the field they are about. An unknown reason keeps the meaning of its HTTP status. */
export function classifySendgrid({ body }: Pick<HttpFailure, 'body'>): ErrorCategory | null {
  const fields = asList(body.errors).map((error) => String(asRecord(error).field));
  if (fields.some((field) => /^from\b/.test(field))) return 'invalid_sender';
  return fields.some((field) => /^personalizations\..*\b(to|cc|bcc)\b/.test(field))
    ? 'invalid_recipient'
    : null;
}

/**
 * SendGrid repeats a failed request for up to 24 hours. Its documentation does not say whether a
 * repeated request gets a new timestamp, so the window has to cover the old one as well.
 */
const MAX_AGE_HOURS = 25;

const EVENTS: Record<string, ProviderEvent['type']> = {
  processed: 'accepted',
  delivered: 'delivered',
  deferred: 'deferred',
  bounce: 'bounced',
  dropped: 'failed',
  open: 'opened',
  click: 'clicked',
  spamreport: 'complained',
};

export function parseSendgridEvents(input: unknown): ProviderEvent[] {
  return (Array.isArray(input) ? input : []).map(asRecord).flatMap((event) => {
    const type = EVENTS[String(event.event)];
    if (!type) return [];
    return {
      type,
      // Differs from the X-Message-Id of the send request, so our own id finds the email.
      providerMessageId: stringOrNull(event.sg_message_id),
      emailId: stringOrNull(event[EMAIL_ID_FIELD]),
      eventId: stringOrNull(event.sg_event_id),
      recipient: stringOrNull(event.email),
      occurredAt: new Date(Number(event.timestamp) * 1000).toISOString(),
      // "blocked" is a temporary refusal, "bounce" a permanent one.
      permanent: event.type === 'bounce',
      reason: stringOrNull(event.reason) ?? stringOrNull(event.response),
    };
  });
}

export const sendgrid = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config,
  credentials: apiKeyCredentials,
  webhook: {
    secret: 'provided',
    receive({ headers, body }, secret) {
      const timestamp = headers['x-twilio-email-event-webhook-timestamp'] ?? '';
      const signature = headers['x-twilio-email-event-webhook-signature'];
      verifyPublicKeySignature(signature, timestamp + body, parsePublicKey(secret));
      verifyAge(timestamp, MAX_AGE_HOURS);
      return parseSendgridEvents(JSON.parse(body));
    },
  },
  create({
    config: { region },
    credentials,
    options,
  }: ProviderContext<z.infer<typeof config>, { apiKey: string }>) {
    const api = `https://${HOSTS[region]}/v3`;
    const headers = {
      Authorization: `Bearer ${credentials.apiKey}`,
      'Content-Type': 'application/json',
    };
    return {
      async send(message) {
        const result = await requestJson(
          {
            method: 'POST',
            url: `${api}/mail/send`,
            headers,
            body: JSON.stringify({
              personalizations: [
                {
                  to: recipients(message.to),
                  ...(message.cc.length > 0 && { cc: recipients(message.cc) }),
                  ...(message.bcc.length > 0 && { bcc: recipients(message.bcc) }),
                },
              ],
              from: message.from,
              ...(message.replyTo.length > 0 && { reply_to_list: recipients(message.replyTo) }),
              subject: message.subject,
              // Plain text has to come first.
              content: [
                ...(message.text ? [{ type: 'text/plain', value: message.text }] : []),
                ...(message.html ? [{ type: 'text/html', value: message.html }] : []),
              ],
              ...(Object.keys(message.headers).length > 0 && { headers: message.headers }),
              custom_args: { [EMAIL_ID_FIELD]: message.idempotencyKey },
              ...(message.attachments && {
                attachments: message.attachments.map((file) => ({
                  content: base64(file.content),
                  type: file.contentType,
                  filename: file.filename,
                  disposition: file.contentId ? 'inline' : 'attachment',
                  ...(file.contentId && { content_id: file.contentId }),
                })),
              }),
            }),
            timeoutMs: options.timeoutMs,
          },
          classifySendgrid,
        );
        return {
          providerMessageId: result.headers.get('x-message-id'),
          rejectedRecipients: [],
        };
      },
      async verifyConnection() {
        await requestJson(
          { method: 'GET', url: `${api}/scopes`, headers, timeoutMs: options.timeoutMs },
          classifySendgrid,
        );
        return 'ok';
      },
      async getDomain(name) {
        const { body } = await requestJson(
          {
            method: 'GET',
            url: `${api}/whitelabel/domains?domain=${encodeURIComponent(name)}`,
            headers,
            timeoutMs: options.timeoutMs,
          },
          classifySendgrid,
        );
        // The answer is a bare list, which arrives here as an object with numeric keys.
        const domain = Object.values(body)
          .map(asRecord)
          .find((item) => item.domain === name);
        if (!domain) return null;
        return {
          status: domain.valid === true ? 'verified' : 'pending',
          records: Object.values(asRecord(domain.dns))
            .map(asRecord)
            .filter(({ host, data }) => host && data)
            .map(({ type, host, data }) => ({
              type: String(type).toUpperCase(),
              name: String(host),
              value: String(data),
            })),
        };
      },
    };
  },
});

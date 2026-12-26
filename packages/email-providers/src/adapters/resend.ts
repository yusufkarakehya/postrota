import { z } from 'zod';
import { asList, asRecord, requestJson, stringOrNull, type HttpFailure } from '../http.js';
import type { DnsRecord, ErrorCategory, ProviderEvent } from '../types.js';
import { verifyStandardWebhook } from '../webhook.js';
import {
  apiKeyCredentials,
  base64,
  defineProvider,
  EMAIL_ID_FIELD,
  formatAddress,
  type ProviderContext,
} from './define.js';

// https://resend.com/docs/api-reference/emails/send-email
const API = 'https://api.resend.com';

export function classifyResend({ status, body }: HttpFailure): ErrorCategory | null {
  const name = String(body.name);
  const message = String(body.message);
  if (name === 'daily_quota_exceeded' || name === 'monthly_quota_exceeded') return 'quota_exceeded';
  // The first request with this key is still running, so its result is not known yet.
  if (name === 'concurrent_idempotent_requests') return 'unknown_outcome';
  if (name === 'validation_error') {
    if (/api key/i.test(message)) return 'authentication';
    if (status === 403) return 'domain_verification';
  }
  if (name === 'invalid_from_address') return 'invalid_sender';
  return null;
}

const EVENTS: Record<string, ProviderEvent['type']> = {
  'email.sent': 'accepted',
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'deferred',
  'email.bounced': 'bounced',
  'email.failed': 'failed',
  'email.suppressed': 'failed',
  'email.opened': 'opened',
  'email.clicked': 'clicked',
  'email.complained': 'complained',
};

export function parseResendEvent(input: unknown, eventId: string | null): ProviderEvent[] {
  const event = asRecord(input);
  const type = EVENTS[String(event.type)];
  if (!type) return [];
  const data = asRecord(event.data);
  const bounce = asRecord(data.bounce);
  const recipients = asList(data.to).map(String);
  return (recipients.length > 0 ? recipients : [null]).map((recipient) => ({
    type,
    providerMessageId: stringOrNull(data.email_id),
    emailId: stringOrNull(asRecord(data.tags)[EMAIL_ID_FIELD]),
    eventId: eventId && `${eventId}:${recipient}`,
    recipient,
    occurredAt: String(event.created_at),
    permanent: bounce.type === 'Permanent',
    reason: stringOrNull(bounce.message) ?? stringOrNull(asRecord(data.failed).reason),
  }));
}

export const resend = defineProvider({
  capabilities: { api: 'https', idempotent: true, attachments: true },
  config: z.strictObject({}),
  credentials: apiKeyCredentials,
  webhook: {
    secret: 'provided',
    receive({ headers, body }, secret) {
      verifyStandardWebhook('svix', headers, body, secret);
      return parseResendEvent(JSON.parse(body), headers['svix-id'] ?? null);
    },
  },
  create({ credentials, options }: ProviderContext<object, { apiKey: string }>) {
    const headers = {
      Authorization: `Bearer ${credentials.apiKey}`,
      'Content-Type': 'application/json',
      'User-Agent': 'postrota',
    };
    return {
      async send(message) {
        const { body } = await requestJson(
          {
            method: 'POST',
            url: `${API}/emails`,
            headers: { ...headers, 'Idempotency-Key': message.idempotencyKey },
            body: JSON.stringify({
              from: formatAddress(message.from),
              to: message.to,
              ...(message.cc.length > 0 && { cc: message.cc }),
              ...(message.bcc.length > 0 && { bcc: message.bcc }),
              ...(message.replyTo.length > 0 && { reply_to: message.replyTo }),
              subject: message.subject,
              html: message.html,
              // An empty string stops Resend from inventing a text version.
              text: message.text ?? '',
              headers: message.headers,
              tags: [{ name: EMAIL_ID_FIELD, value: message.idempotencyKey }],
              ...(message.attachments && {
                attachments: message.attachments.map((file) => ({
                  filename: file.filename,
                  content: base64(file.content),
                  content_type: file.contentType,
                  ...(file.contentId && { content_id: file.contentId }),
                })),
              }),
            }),
            timeoutMs: options.timeoutMs,
          },
          classifyResend,
        );
        return { providerMessageId: stringOrNull(body.id), rejectedRecipients: [] };
      },
      async verifyConnection() {
        await requestJson(
          { method: 'GET', url: `${API}/domains`, headers, timeoutMs: options.timeoutMs },
          classifyResend,
        ).catch((error: { code?: string; message?: string }) => {
          // A valid key that may only send emails is refused here, which proves that it works.
          if (error.code === 'restricted_api_key' && /only send/i.test(error.message ?? '')) return;
          throw error;
        });
        return 'ok';
      },
      async getDomain(name) {
        const get = async (path: string) =>
          (
            await requestJson(
              { method: 'GET', url: API + path, headers, timeoutMs: options.timeoutMs },
              classifyResend,
            )
          ).body;
        const domains = asList((await get('/domains?limit=100')).data).map(asRecord);
        const id = stringOrNull(domains.find((domain) => domain.name === name)?.id);
        if (!id) return null;
        const domain = await get(`/domains/${encodeURIComponent(id)}`);
        const { status } = domain;
        return {
          status: status === 'verified' ? 'verified' : status === 'failed' ? 'failed' : 'pending',
          records: asList(domain.records)
            .map(asRecord)
            .map((record): DnsRecord => ({
              type: String(record.type),
              // Resend gives names relative to the registered domain, which only it knows.
              name: String(record.name),
              value: String(record.value),
              ...(typeof record.priority === 'number' && { priority: record.priority }),
            })),
        };
      },
    };
  },
});

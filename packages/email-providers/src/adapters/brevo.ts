import { z } from 'zod';
import { asList, asRecord, requestJson, stringOrNull, type HttpFailure } from '../http.js';
import { ProviderError, type ErrorCategory, type ProviderEvent } from '../types.js';
import { verifyToken } from '../webhook.js';
import {
  apiKeyCredentials,
  base64,
  defineProvider,
  recipientObjects as recipients,
  textToHtml,
  type ProviderContext,
} from './define.js';

// https://developers.brevo.com/reference/send-transac-email
const API = 'https://api.brevo.com/v3';

export function classifyBrevo({ body }: HttpFailure): ErrorCategory | null {
  const code = String(body.code);
  const message = String(body.message);
  if (code === 'not_enough_credits') return 'quota_exceeded';
  if (['unauthorized', 'permission_denied', 'account_under_validation'].includes(code)) {
    return 'authentication';
  }
  if (/sender/i.test(message)) return 'invalid_sender';
  return null;
}

const EVENTS: Record<string, ProviderEvent['type']> = {
  request: 'accepted',
  delivered: 'delivered',
  deferred: 'deferred',
  soft_bounce: 'bounced',
  hard_bounce: 'bounced',
  invalid_email: 'bounced',
  blocked: 'failed',
  error: 'failed',
  opened: 'opened',
  unique_opened: 'opened',
  click: 'clicked',
  spam: 'complained',
};

export function parseBrevoEvent(input: unknown): ProviderEvent[] {
  const event = asRecord(input);
  const name = String(event.event);
  const type = EVENTS[name];
  if (!type) return [];
  return [
    {
      type,
      providerMessageId: stringOrNull(event['message-id']),
      emailId: stringOrNull(event['X-Mailin-custom']),
      eventId: null,
      recipient: stringOrNull(event.email),
      occurredAt: new Date(Number(event.ts_event) * 1000).toISOString(),
      permanent: name === 'hard_bounce' || name === 'invalid_email',
      reason: stringOrNull(event.reason),
    },
  ];
}

export const brevo = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config: z.strictObject({}),
  credentials: apiKeyCredentials,
  webhook: {
    secret: 'generated',
    receive({ headers, body }, secret) {
      verifyToken(headers, secret);
      return parseBrevoEvent(JSON.parse(body));
    },
  },
  create({ credentials, options }: ProviderContext<object, { apiKey: string }>) {
    const headers = {
      'api-key': credentials.apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    return {
      async send(message) {
        const [replyTo] = message.replyTo;
        const { body } = await requestJson(
          {
            method: 'POST',
            url: `${API}/smtp/email`,
            headers,
            body: JSON.stringify({
              sender: message.from,
              to: recipients(message.to),
              ...(message.cc.length > 0 && { cc: recipients(message.cc) }),
              ...(message.bcc.length > 0 && { bcc: recipients(message.bcc) }),
              // Brevo takes a single reply-to address.
              ...(replyTo && { replyTo: { email: replyTo } }),
              subject: message.subject,
              // htmlContent is required even for text-only emails.
              htmlContent: message.html ?? textToHtml(message.text ?? ''),
              ...(message.text !== undefined && { textContent: message.text }),
              headers: {
                ...Object.fromEntries(
                  Object.entries(message.headers).filter(
                    ([name]) => name.toLowerCase() !== 'x-mailin-custom',
                  ),
                ),
                'X-Mailin-custom': message.idempotencyKey,
              },
              ...(message.attachments && {
                attachment: message.attachments.map(({ filename, content }) => ({
                  name: filename,
                  content: base64(content),
                })),
              }),
            }),
            timeoutMs: options.timeoutMs,
          },
          classifyBrevo,
        );
        return { providerMessageId: stringOrNull(body.messageId), rejectedRecipients: [] };
      },
      async verifyConnection() {
        await requestJson(
          { method: 'GET', url: `${API}/account`, headers, timeoutMs: options.timeoutMs },
          classifyBrevo,
        );
        return 'ok';
      },
      async getQuota() {
        const { body } = await requestJson(
          { method: 'GET', url: `${API}/account`, headers, timeoutMs: options.timeoutMs },
          classifyBrevo,
        );
        const plan = asList(body.plan)
          .map(asRecord)
          .find((item) => item.creditsType === 'sendLimit' && item.type !== 'sms');
        return typeof plan?.credits === 'number'
          ? { period: 'plan', limit: null, remaining: plan.credits }
          : null;
      },
      async getDomain(name) {
        try {
          const { body } = await requestJson(
            {
              method: 'GET',
              url: `${API}/senders/domains/${encodeURIComponent(name)}`,
              headers,
              timeoutMs: options.timeoutMs,
            },
            classifyBrevo,
          );
          return {
            status: body.verified === true && body.authenticated === true ? 'verified' : 'pending',
            records: Object.values(asRecord(body.dns_records))
              .map(asRecord)
              .filter(({ type, value }) => type && value)
              .map(({ type, host_name: host, value }) => ({
                type: String(type),
                name: stringOrNull(host) ?? '@',
                value: String(value),
              })),
          };
        } catch (error) {
          if (error instanceof ProviderError && error.code === 'document_not_found') return null;
          throw error;
        }
      },
    };
  },
});

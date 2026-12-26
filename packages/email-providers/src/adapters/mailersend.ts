import { z } from 'zod';
import { asList, asRecord, requestJson, stringOrNull, type HttpFailure } from '../http.js';
import { ProviderError, type ErrorCategory, type ProviderEvent } from '../types.js';
import { verifyHexHmac } from '../webhook.js';
import {
  apiKeyCredentials,
  base64,
  defineProvider,
  recipientObjects as recipients,
  type ProviderContext,
} from './define.js';

// https://developers.mailersend.com/api/v1/email.html
const API = 'https://api.mailersend.com/v1';

// https://developers.mailersend.com/general.html#other-error-response-messages
const CODES: Record<string, ErrorCategory> = {
  MS42204: 'quota_exceeded',
  MS42207: 'domain_verification',
  MS42222: 'quota_exceeded',
  MS42225: 'quota_exceeded',
  MS42242: 'quota_exceeded',
  MS42901: 'quota_exceeded',
};

export function classifyMailersend({ body }: Pick<HttpFailure, 'body'>): ErrorCategory | null {
  const errors = asRecord(body.errors);
  const [code] = /MS\d{5}/.exec(`${String(body.message)} ${JSON.stringify(errors)}`) ?? [];
  if (code && CODES[code]) return CODES[code];
  const fields = Object.keys(errors);
  if (fields.includes('from.email')) return 'invalid_sender';
  return fields.some((field) => /^(to|cc|bcc)\b/.test(field)) ? 'invalid_recipient' : null;
}

const EVENTS: Record<string, ProviderEvent['type']> = {
  'activity.sent': 'accepted',
  'activity.delivered': 'delivered',
  'activity.deferred': 'deferred',
  'activity.soft_bounced': 'bounced',
  'activity.hard_bounced': 'bounced',
  'activity.suppressed': 'failed',
  'activity.opened': 'opened',
  'activity.clicked': 'clicked',
  'activity.spam_complaint': 'complained',
};

export function parseMailersendEvent(input: unknown): ProviderEvent[] {
  const event = asRecord(input);
  const name = String(event.type);
  const type = EVENTS[name];
  if (!type) return [];
  const data = asRecord(event.data);
  const meta = asRecord(data.meta);
  return [
    {
      type,
      providerMessageId: stringOrNull(data.message_id),
      emailId: null,
      eventId: stringOrNull(data.id),
      recipient: stringOrNull(data.recipient),
      occurredAt: new Date(String(event.created_at)).toISOString(),
      permanent: name === 'activity.hard_bounced',
      reason: stringOrNull(meta.bounce_reason) ?? stringOrNull(meta.suppression_reason),
    },
  ];
}

export const mailersend = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config: z.strictObject({}),
  credentials: apiKeyCredentials,
  webhook: {
    secret: 'provided',
    receive({ headers, body }, secret) {
      verifyHexHmac(headers.signature, body, secret);
      return parseMailersendEvent(JSON.parse(body));
    },
  },
  create({ credentials, options }: ProviderContext<object, { apiKey: string }>) {
    const headers = {
      Authorization: `Bearer ${credentials.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    const get = async (path: string) =>
      (
        await requestJson(
          { method: 'GET', url: API + path, headers, timeoutMs: options.timeoutMs },
          classifyMailersend,
        )
      ).body;
    return {
      async send(message) {
        const [replyTo] = message.replyTo;
        const customHeaders = Object.entries(message.headers);
        const result = await requestJson(
          {
            method: 'POST',
            url: `${API}/email`,
            headers,
            body: JSON.stringify({
              from: {
                email: message.from.email,
                ...(message.from.name && { name: message.from.name.replace(/[<>]/g, '') }),
              },
              to: recipients(message.to),
              ...(message.cc.length > 0 && { cc: recipients(message.cc) }),
              ...(message.bcc.length > 0 && { bcc: recipients(message.bcc) }),
              ...(replyTo && { reply_to: { email: replyTo } }),
              subject: message.subject,
              ...(message.text !== undefined && { text: message.text }),
              ...(message.html !== undefined && { html: message.html }),
              ...(customHeaders.length > 0 && {
                headers: customHeaders.map(([name, value]) => ({ name, value })),
              }),
              ...(message.attachments && {
                attachments: message.attachments.map((file) => ({
                  filename: file.filename,
                  content: base64(file.content),
                  disposition: file.contentId ? 'inline' : 'attachment',
                  ...(file.contentId && { id: file.contentId }),
                })),
              }),
            }),
            timeoutMs: options.timeoutMs,
          },
          classifyMailersend,
        );
        const warnings = asList(result.body.warnings).map(asRecord);
        if (warnings.some(({ type }) => type === 'ALL_SUPPRESSED')) {
          throw new ProviderError('invalid_recipient', 'MailerSend suppresses every recipient');
        }
        return {
          providerMessageId: result.headers.get('x-message-id'),
          rejectedRecipients: warnings
            .filter(({ type }) => type === 'SOME_SUPPRESSED')
            .flatMap(({ recipients: list }) => asList(list))
            .map((item) => String(asRecord(item).email)),
        };
      },
      async verifyConnection() {
        await get('/domains?limit=10');
        return 'ok';
      },
      async getDomain(name) {
        const domains = asList((await get('/domains?limit=100')).data).map(asRecord);
        const domain = domains.find((item) => item.name === name);
        const id = stringOrNull(domain?.id);
        if (!domain || !id) return null;
        const { data } = await get(`/domains/${encodeURIComponent(id)}/dns-records`);
        return {
          status: domain.is_verified === true ? 'verified' : 'pending',
          records: Object.values(asRecord(data))
            .map(asRecord)
            .filter(({ hostname, type, value }) => hostname && type && value)
            .map(({ hostname, type, value }) => ({
              type: String(type),
              name: String(hostname),
              value: String(value),
            })),
        };
      },
    };
  },
});

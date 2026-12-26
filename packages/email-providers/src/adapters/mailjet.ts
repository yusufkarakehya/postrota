import { z } from 'zod';
import { asList, asRecord, requestJson, stringOrNull, type HttpFailure } from '../http.js';
import { ProviderError, type ErrorCategory, type ProviderEvent } from '../types.js';
import { verifyToken } from '../webhook.js';
import { base64, defineProvider, type ProviderContext } from './define.js';

// https://dev.mailjet.com/docs/email-api/send-api-v31/send-basic-email
const API = 'https://api.mailjet.com';
const key = z.string().regex(/^[\x21-\x7e]{8,200}$/, 'Must be a valid key');
const credentials = z.strictObject({ apiKey: key, secretKey: key });

const errorsOf = (body: Record<string, unknown>) =>
  asList(asRecord(asList(body.Messages)[0]).Errors).map(asRecord);

export function classifyMailjet({ body }: Pick<HttpFailure, 'body'>): ErrorCategory | null {
  const codes = errorsOf(body).map((error) => String(error.ErrorCode));
  if (codes.includes('send-0008') || codes.includes('send-0007')) return 'invalid_sender';
  if (codes.includes('mj-0001') || codes.includes('mj-0015')) return 'authentication';
  if (codes.includes('mj-0013')) return 'invalid_recipient';
  return null;
}

const EVENTS: Record<string, ProviderEvent['type']> = {
  // Mailjet's "sent" means that the receiving server took the email.
  sent: 'delivered',
  bounce: 'bounced',
  blocked: 'failed',
  open: 'opened',
  click: 'clicked',
  spam: 'complained',
};

export function parseMailjetEvents(input: unknown): ProviderEvent[] {
  return (Array.isArray(input) ? input : [input]).map(asRecord).flatMap((event) => {
    const type = EVENTS[String(event.event)];
    if (!type) return [];
    return {
      type,
      providerMessageId: stringOrNull(event.Message_GUID),
      emailId: stringOrNull(event.CustomID),
      eventId: null,
      recipient: stringOrNull(event.email),
      occurredAt: new Date(Number(event.time) * 1000).toISOString(),
      permanent: event.hard_bounce === true,
      reason: stringOrNull(event.comment) ?? stringOrNull(event.error),
    };
  });
}

export const mailjet = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config: z.strictObject({}),
  credentials,
  webhook: {
    secret: 'generated',
    receive({ headers, body }, secret) {
      verifyToken(headers, secret);
      return parseMailjetEvents(JSON.parse(body));
    },
  },
  create({ credentials: auth, options }: ProviderContext<object, z.infer<typeof credentials>>) {
    const headers = {
      Authorization: `Basic ${base64(Buffer.from(`${auth.apiKey}:${auth.secretKey}`))}`,
      'Content-Type': 'application/json',
    };
    const recipients = (emails: string[]) => emails.map((email) => ({ Email: email }));
    return {
      async send(message) {
        const [replyTo] = message.replyTo;
        const files = (message.attachments ?? []).map((file) => ({
          Filename: file.filename,
          ContentType: file.contentType,
          Base64Content: base64(file.content),
          ...(file.contentId && { ContentID: file.contentId }),
        }));
        const inline = files.filter((file) => 'ContentID' in file);
        const attached = files.filter((file) => !('ContentID' in file));
        const { body } = await requestJson(
          {
            method: 'POST',
            url: `${API}/v3.1/send`,
            headers,
            body: JSON.stringify({
              Messages: [
                {
                  From: {
                    Email: message.from.email,
                    ...(message.from.name && { Name: message.from.name }),
                  },
                  To: recipients(message.to),
                  ...(message.cc.length > 0 && { Cc: recipients(message.cc) }),
                  ...(message.bcc.length > 0 && { Bcc: recipients(message.bcc) }),
                  ...(replyTo && { ReplyTo: { Email: replyTo } }),
                  Subject: message.subject,
                  ...(message.text !== undefined && { TextPart: message.text }),
                  ...(message.html !== undefined && { HTMLPart: message.html }),
                  ...(Object.keys(message.headers).length > 0 && { Headers: message.headers }),
                  ...(attached.length > 0 && { Attachments: attached }),
                  ...(inline.length > 0 && { InlinedAttachments: inline }),
                  CustomID: message.idempotencyKey,
                },
              ],
            }),
            timeoutMs: options.timeoutMs,
          },
          classifyMailjet,
        );
        const result = asRecord(asList(body.Messages)[0]);
        if (result.Status === 'error') {
          const [error] = errorsOf(body);
          throw new ProviderError(
            classifyMailjet({ body }) ?? 'permanent',
            stringOrNull(error?.ErrorMessage) ?? 'Mailjet refused the email',
            stringOrNull(error?.ErrorCode),
          );
        }
        return {
          providerMessageId: stringOrNull(asRecord(asList(result.To)[0]).MessageUUID),
          rejectedRecipients: [],
        };
      },
      async verifyConnection() {
        await requestJson(
          {
            method: 'GET',
            url: `${API}/v3/REST/eventcallbackurl?Limit=1`,
            headers,
            timeoutMs: options.timeoutMs,
          },
          classifyMailjet,
        );
        return 'ok';
      },
    };
  },
});

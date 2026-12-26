import { z } from 'zod';
import { asList, asRecord, requestJson, stringOrNull, type HttpFailure } from '../http.js';
import { ProviderError, type ErrorCategory, type ProviderEvent } from '../types.js';
import { verifyToken } from '../webhook.js';
import {
  apiKeyCredentials,
  base64,
  defineProvider,
  formatAddress,
  type ProviderContext,
} from './define.js';

// https://developers.smtp2go.com/reference/send-standard-email
const HOSTS = {
  global: 'api.smtp2go.com',
  us: 'us-api.smtp2go.com',
  eu: 'eu-api.smtp2go.com',
  au: 'au-api.smtp2go.com',
} as const;
const config = z.strictObject({ region: z.enum(['global', 'us', 'eu', 'au']).default('global') });

/**
 * From https://support.smtp2go.com/hc/en-gb/articles/13990494697369-Common-Sending-Errors
 * Several texts can come at once, so problems of the account go before those of a recipient.
 */
const TEXTS: [RegExp, ErrorCategory][] = [
  [/email allowance is exhausted/i, 'quota_exceeded'],
  [/rate ?limit exceeded|exceeded the allowed sending|too many (concurrent|conn)/i, 'rate_limit'],
  [/incorrect authentication data|relay access denied - please authenticate/i, 'authentication'],
  [/(username|ip address)( on this account)? is not allowed to send/i, 'authentication'],
  [/isn['’]t in the ip allow ?list|ipaddr is blocked/i, 'authentication'],
  [/sender domain not verified/i, 'domain_verification'],
  [/unable to verify sender|sender verify/i, 'invalid_sender'],
  [/sender is not on your allowed list|is on your banned list/i, 'invalid_sender'],
  [/asked not to receive your email|unroutable domain/i, 'invalid_recipient'],
  // The owner of the account chose who may get emails.
  [/is not on your allow list/i, 'permanent'],
];

/** Unknown texts keep the meaning of the HTTP status. */
export function classifySmtp2go({ body }: Pick<HttpFailure, 'body'>): ErrorCategory | null {
  const {
    error_code: code,
    error,
    field_validation_errors: invalid,
  } = {
    ...body,
    ...asRecord(body.data),
  };
  if (String(code).endsWith('ENDPOINT_PERMISSION_DENIED')) return 'authentication';
  if (asRecord(invalid).fieldname === 'sender') return 'invalid_sender';
  return TEXTS.find(([text]) => text.test(String(error)))?.[1] ?? null;
}

const EVENTS: Record<string, ProviderEvent['type']> = {
  processed: 'accepted',
  delivered: 'delivered',
  bounce: 'bounced',
  reject: 'failed',
  open: 'opened',
  click: 'clicked',
  spam: 'complained',
};

export function parseSmtp2goEvent(input: unknown): ProviderEvent[] {
  const event = asRecord(input);
  const type = EVENTS[String(event.event)];
  if (!type) return [];
  const time = String(event.time);
  // The time is UTC but does not always say so.
  const date = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(time) ? time : `${time.replace(' ', 'T')}Z`);
  return [
    {
      type,
      providerMessageId: stringOrNull(event.email_id),
      emailId: null,
      eventId: null,
      recipient: stringOrNull(event.rcpt),
      occurredAt: (Number.isNaN(date.getTime()) ? new Date() : date).toISOString(),
      permanent: event.bounce === 'hard',
      reason: stringOrNull(event.message) ?? stringOrNull(event.context),
    },
  ];
}

export const smtp2go = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config,
  credentials: apiKeyCredentials,
  webhook: {
    secret: 'generated',
    receive({ headers, body }, secret) {
      verifyToken(headers, secret);
      return parseSmtp2goEvent(JSON.parse(body));
    },
  },
  create({
    config: { region },
    credentials,
    options,
  }: ProviderContext<z.infer<typeof config>, { apiKey: string }>) {
    const post = async (path: string, body: object) => {
      const result = await requestJson(
        {
          method: 'POST',
          url: `https://${HOSTS[region]}/v3${path}`,
          headers: {
            'X-Smtp2go-Api-Key': credentials.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          timeoutMs: options.timeoutMs,
        },
        classifySmtp2go,
      );
      return asRecord(result.body.data);
    };
    return {
      async send(message) {
        const files = (message.attachments ?? []).map((file) => ({
          inline: file.contentId !== null,
          file: {
            // Inline images are referred to by their file name.
            filename: file.contentId ?? file.filename,
            mimetype: file.contentType,
            fileblob: base64(file.content),
          },
        }));
        const pick = (inline: boolean) =>
          files.filter((item) => item.inline === inline).map(({ file }) => file);
        const customHeaders = [
          ...Object.entries(message.headers).map(([header, value]) => ({ header, value })),
          ...(message.replyTo.length > 0
            ? [{ header: 'Reply-To', value: message.replyTo.join(', ') }]
            : []),
        ];
        const data = await post('/email/send', {
          sender: formatAddress(message.from),
          to: message.to,
          ...(message.cc.length > 0 && { cc: message.cc }),
          ...(message.bcc.length > 0 && { bcc: message.bcc }),
          subject: message.subject,
          ...(message.html !== undefined && { html_body: message.html }),
          ...(message.text !== undefined && { text_body: message.text }),
          ...(customHeaders.length > 0 && { custom_headers: customHeaders }),
          ...(pick(false).length > 0 && { attachments: pick(false) }),
          ...(pick(true).length > 0 && { inlines: pick(true) }),
        });
        // Failures come with status 200 as well.
        if (Number(data.failed) > 0) {
          const reason = asList(data.failures).map((item) =>
            typeof item === 'string' ? item : JSON.stringify(item),
          );
          throw new ProviderError(
            // The reason is free text. Trying again or elsewhere is safe: nothing was sent.
            classifySmtp2go({ body: { data: { error: reason.join(' ') } } }) ?? 'temporary',
            reason.join('; ') || 'SMTP2GO refused the email',
          );
        }
        return { providerMessageId: stringOrNull(data.email_id), rejectedRecipients: [] };
      },
      // Keys may be limited to sending, so a refused report would not prove that a key is wrong.
      verifyConnection: () => Promise.resolve('unsupported'),
    };
  },
});

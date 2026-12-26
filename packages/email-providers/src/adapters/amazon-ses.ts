import { createHash, createHmac, X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { asList, asRecord, requestJson, stringOrNull, type HttpFailure } from '../http.js';
import {
  InvalidWebhookError,
  ProviderError,
  type ErrorCategory,
  type ProviderEvent,
} from '../types.js';
import { verifyPublicKeySignature } from '../webhook.js';
import {
  base64,
  defineProvider,
  EMAIL_ID_FIELD,
  formatAddress,
  type ProviderContext,
} from './define.js';

// https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html
const config = z.strictObject({
  region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'Example: eu-central-1'),
  /** Needed for delivery events: its event destination has to be an SNS topic. */
  configurationSet: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
});
const credentials = z.strictObject({
  accessKeyId: z.string().regex(/^[A-Z0-9]{16,128}$/),
  secretAccessKey: z.string().regex(/^[\x21-\x7e]{20,200}$/),
});

export function classifySes({ code, body }: HttpFailure): ErrorCategory | null {
  const message = String(body.message ?? body.Message);
  switch (code) {
    case 'TooManyRequestsException':
      return 'rate_limit';
    case 'LimitExceededException':
      return 'quota_exceeded';
    case 'MailFromDomainNotVerifiedException':
      return 'domain_verification';
    case 'AccountSuspendedException':
    case 'SendingPausedException':
      return 'provider_unavailable';
    case 'NotFoundException':
      return 'authentication';
    case 'MessageRejected':
      return /not verified/i.test(message) ? 'domain_verification' : 'permanent';
    default:
      return null;
  }
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const hmac = (key: string | Buffer, value: string) =>
  createHmac('sha256', key).update(value).digest();

/** AWS Signature Version 4 for JSON requests without a query string. */
export function signAwsRequest(
  method: string,
  url: URL,
  body: string,
  region: string,
  { accessKeyId, secretAccessKey }: z.infer<typeof credentials>,
  service = 'ses',
  now = new Date(),
): Record<string, string> {
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = time.slice(0, 8);
  const headers = { 'content-type': 'application/json', host: url.host, 'x-amz-date': time };
  const signedHeaders = Object.keys(headers).join(';');
  const canonical = [
    method,
    url.pathname
      .split('/')
      // Every service except S3 encodes the already encoded path once more.
      .map((part) => encodeURIComponent(part))
      .join('/'),
    '',
    ...Object.entries(headers).map(([name, value]) => `${name}:${value}`),
    '',
    signedHeaders,
    sha256(body),
  ].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const key = [day, region, service, 'aws4_request'].reduce<string | Buffer>(
    hmac,
    `AWS4${secretAccessKey}`,
  );
  const signature = createHmac('sha256', key)
    .update(['AWS4-HMAC-SHA256', time, scope, sha256(canonical)].join('\n'))
    .digest('hex');
  return {
    'content-type': headers['content-type'],
    'x-amz-date': time,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

const EVENTS: Record<string, ProviderEvent['type']> = {
  Send: 'accepted',
  Delivery: 'delivered',
  DeliveryDelay: 'deferred',
  Bounce: 'bounced',
  Reject: 'failed',
  'Rendering Failure': 'failed',
  Open: 'opened',
  Click: 'clicked',
  Complaint: 'complained',
};
const DETAILS: Record<string, string> = {
  Delivery: 'delivery',
  DeliveryDelay: 'deliveryDelay',
  Bounce: 'bounce',
  Reject: 'reject',
  Open: 'open',
  Click: 'click',
  Complaint: 'complaint',
};

export function parseSesEvent(input: unknown, eventId: string | null): ProviderEvent[] {
  const event = asRecord(input);
  const name = String(event.eventType);
  const type = EVENTS[name];
  if (!type) return [];
  const mail = asRecord(event.mail);
  const details = asRecord(event[DETAILS[name] ?? '']);
  const listed =
    details.bouncedRecipients ??
    details.complainedRecipients ??
    details.delayedRecipients ??
    details.recipients ??
    mail.destination;
  const recipients = asList(listed).map((item) => {
    const address = typeof item === 'string' ? item : stringOrNull(asRecord(item).emailAddress);
    return { address, reason: stringOrNull(asRecord(item).diagnosticCode) };
  });
  return recipients.map(({ address, reason }) => ({
    type,
    providerMessageId: stringOrNull(mail.messageId),
    emailId: stringOrNull(asList(asRecord(mail.tags)[EMAIL_ID_FIELD])[0]),
    eventId: eventId && `${eventId}:${address}`,
    recipient: address,
    occurredAt: String(details.timestamp ?? mail.timestamp),
    permanent: details.bounceType === 'Permanent',
    reason: reason ?? stringOrNull(details.reason),
  }));
}

const isSnsHost = (url: URL) =>
  url.protocol === 'https:' && /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/.test(url.host);

const certificates = new Map<string, X509Certificate>();
async function fetchCertificate(address: string): Promise<X509Certificate> {
  const url = new URL(address);
  const isCertificate = url.pathname.endsWith('.pem') && url.search === '';
  if (!isSnsHost(url) || !isCertificate)
    throw new InvalidWebhookError('The certificate is not from Amazon SNS');
  let certificate = certificates.get(url.href);
  if (!certificate || new Date(certificate.validTo) < new Date()) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`The certificate could not be read: ${response.status}`);
    certificate = new X509Certificate(await response.text());
    if (certificates.size > 20) certificates.clear();
    certificates.set(url.href, certificate);
  }
  return certificate;
}

/** The fields and their order are fixed by Amazon. */
export function snsStringToSign(message: Record<string, unknown>): string {
  const names =
    message.Type === 'Notification'
      ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return names
    .filter((name) => typeof message[name] === 'string')
    .map((name) => `${name}\n${message[name] as string}\n`)
    .join('');
}

export const amazonSes = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config,
  credentials,
  webhook: {
    // The ARN of the SNS topic. The signature proves that Amazon sent it, the ARN who asked for it.
    secret: 'provided',
    async receive({ body }, topicArn) {
      const message = asRecord(JSON.parse(body));
      if (message.TopicArn !== topicArn) throw new InvalidWebhookError('Unexpected SNS topic');
      const certificate = await fetchCertificate(String(message.SigningCertURL));
      verifyPublicKeySignature(
        stringOrNull(message.Signature) ?? undefined,
        snsStringToSign(message),
        certificate.publicKey,
        message.SignatureVersion === '2' ? 'sha256' : 'sha1',
      );
      if (message.Type === 'SubscriptionConfirmation') {
        const url = new URL(String(message.SubscribeURL));
        if (!isSnsHost(url)) throw new InvalidWebhookError('Unexpected confirmation address');
        await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
        return [];
      }
      if (message.Type !== 'Notification') return [];
      return parseSesEvent(JSON.parse(String(message.Message)), stringOrNull(message.MessageId));
    },
  },
  create({
    config: { region, configurationSet },
    credentials: keys,
    options,
  }: ProviderContext<z.infer<typeof config>, z.infer<typeof credentials>>) {
    const call = async (method: 'GET' | 'POST', path: string, body = '') => {
      const url = new URL(`https://email.${region}.amazonaws.com${path}`);
      const result = await requestJson(
        {
          method,
          url: url.href,
          headers: signAwsRequest(method, url, body, region, keys),
          ...(method === 'POST' && { body }),
          timeoutMs: options.timeoutMs,
        },
        classifySes,
      );
      return result.body;
    };
    const text = (data: string) => ({ Data: data, Charset: 'UTF-8' });
    return {
      async send(message) {
        const body = await call(
          'POST',
          '/v2/email/outbound-emails',
          JSON.stringify({
            FromEmailAddress: formatAddress(encodeName(message.from)),
            Destination: {
              ToAddresses: message.to,
              ...(message.cc.length > 0 && { CcAddresses: message.cc }),
              ...(message.bcc.length > 0 && { BccAddresses: message.bcc }),
            },
            ...(message.replyTo.length > 0 && { ReplyToAddresses: message.replyTo }),
            Content: {
              Simple: {
                Subject: text(message.subject),
                Body: {
                  ...(message.html !== undefined && { Html: text(message.html) }),
                  ...(message.text !== undefined && { Text: text(message.text) }),
                },
                ...(Object.keys(message.headers).length > 0 && {
                  Headers: Object.entries(message.headers).map(([Name, Value]) => ({
                    Name,
                    Value,
                  })),
                }),
                ...(message.attachments && {
                  Attachments: message.attachments.map((file) => ({
                    FileName: file.filename,
                    ContentType: file.contentType,
                    RawContent: base64(file.content),
                    ContentDisposition: file.contentId ? 'INLINE' : 'ATTACHMENT',
                    ContentTransferEncoding: 'BASE64',
                    ...(file.contentId && { ContentId: file.contentId }),
                  })),
                }),
              },
            },
            EmailTags: [{ Name: EMAIL_ID_FIELD, Value: message.idempotencyKey }],
            ...(configurationSet && { ConfigurationSetName: configurationSet }),
          }),
        );
        return { providerMessageId: stringOrNull(body.MessageId), rejectedRecipients: [] };
      },
      async verifyConnection() {
        await call('GET', '/v2/email/account');
        return 'ok';
      },
      async getQuota() {
        const quota = asRecord((await call('GET', '/v2/email/account')).SendQuota);
        const limit = Number(quota.Max24HourSend);
        // Amazon uses -1 for "unlimited".
        if (!(limit >= 0)) return null;
        return { period: 'day', limit, remaining: limit - Number(quota.SentLast24Hours) };
      },
      async getDomain(name) {
        try {
          const identity = await call('GET', `/v2/email/identities/${encodeURIComponent(name)}`);
          const status = identity.VerificationStatus;
          const dkim = asRecord(identity.DkimAttributes);
          const zone = stringOrNull(dkim.SigningHostedZone);
          return {
            status: status === 'SUCCESS' ? 'verified' : status === 'FAILED' ? 'failed' : 'pending',
            // The zone differs between regions, so it is never guessed.
            records: (zone ? asList(dkim.Tokens) : []).map((token) => ({
              type: 'CNAME',
              name: `${String(token)}._domainkey.${name}`,
              value: `${String(token)}.${zone}`,
            })),
          };
        } catch (error) {
          if (error instanceof ProviderError && error.code === 'NotFoundException') return null;
          throw error;
        }
      },
    };
  },
});

/** SES wants names with other than ASCII characters as RFC 2047 encoded words. */
function encodeName({ email, name }: { email: string; name?: string }) {
  if (!name) return { email };
  const isAscii = /^[\x20-\x7e]*$/.test(name);
  return { email, name: isAscii ? name : `=?UTF-8?B?${base64(Buffer.from(name))}?=` };
}

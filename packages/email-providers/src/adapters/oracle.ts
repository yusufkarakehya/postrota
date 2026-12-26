import { createHash, createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { asList, asRecord, requestJson, stringOrNull, type HttpFailure } from '../http.js';
import { toMime } from '../mime.js';
import {
  InvalidWebhookError,
  ProviderError,
  type EmailMessage,
  type ErrorCategory,
  type ProviderEvent,
} from '../types.js';
import { verifyToken } from '../webhook.js';
import { defineProvider, recipientObjects as recipients, type ProviderContext } from './define.js';

// Endpoint and body follow Oracle's own SDK, oci-emaildataplane (API version 20220926).
const ocid = (kind: string) =>
  z.string().regex(new RegExp(`^ocid1\\.${kind}\\.[a-z0-9.-]+$`), `Must be a ${kind} OCID`);

const config = z.strictObject({
  region: z.string().regex(/^[a-z]{2,}(-[a-z]+)+-\d+$/, 'Example: eu-frankfurt-1'),
  /** Compartment of the approved sender. The root compartment has the tenancy OCID. */
  compartmentId: z.union([ocid('compartment'), ocid('tenancy')]),
});

const credentials = z.strictObject({
  tenancyId: ocid('tenancy'),
  userId: ocid('user'),
  fingerprint: z.string().regex(/^([0-9a-f]{2}:){15}[0-9a-f]{2}$/),
  privateKey: z.string().refine((pem) => {
    try {
      return createPrivateKey(pem).asymmetricKeyType === 'rsa';
    } catch {
      return false;
    }
  }, 'Must be an unencrypted RSA private key in PEM format'),
});

export function classifyOracle({ status, body }: HttpFailure): ErrorCategory | null {
  const text = `${String(body.code)} ${String(body.message)}`;
  if (/sender/i.test(text) && status !== 401) return 'invalid_sender';
  if (/quota|limitexceeded/i.test(text)) return 'quota_exceeded';
  // Oracle hides missing permissions behind 404.
  if (status === 404) return 'authentication';
  return null;
}

/** OCI request signature: https://docs.oracle.com/en-us/iaas/Content/API/Concepts/signingrequests.htm */
export function signOracleRequest(
  url: URL,
  body: string | Uint8Array,
  keyId: string,
  privateKey: KeyObject,
  contentType = 'application/json',
  date = new Date(),
): Record<string, string> {
  const signed: [string, string][] = [
    ['x-date', date.toUTCString()],
    ['(request-target)', `post ${url.pathname}`],
    ['host', url.host],
    ['content-type', contentType],
    ['content-length', String(Buffer.byteLength(body))],
    ['x-content-sha256', createHash('sha256').update(body).digest('base64')],
  ];
  const payload = signed.map(([name, value]) => `${name}: ${value}`).join('\n');
  const signature = sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64');
  const names = signed.map(([name]) => name).join(' ');
  const headers = Object.fromEntries(
    // fetch sets these two itself, to the same values.
    signed.filter(([name]) => !['(request-target)', 'host', 'content-length'].includes(name)),
  );
  return {
    ...headers,
    authorization: `Signature version="1",keyId="${keyId}",algorithm="rsa-sha256",headers="${names}",signature="${signature}"`,
  };
}

const EVENTS: Record<string, ProviderEvent['type']> = {
  relay: 'delivered',
  bounce: 'bounced',
  complaint: 'complained',
  open: 'opened',
  click: 'clicked',
};

/**
 * Entries of the "Outbound Relayed" log. Connector Hub sends them through a Notifications topic.
 * https://docs.oracle.com/iaas/Content/Logging/Reference/details_for_emaildelivery.htm
 */
export function parseOracleLogs(input: unknown): ProviderEvent[] {
  const entries = Array.isArray(input) ? input : [input];
  return entries.flatMap((entry) => {
    const outer = asRecord(entry);
    const log = outer.logContent ? asRecord(outer.logContent) : outer;
    const data = asRecord(log.data);
    const type = EVENTS[String(data.action)];
    if (!type) return [];
    return {
      type,
      providerMessageId: stringOrNull(data.messageId)?.replace(/^<|>$/g, '') ?? null,
      emailId: null,
      eventId: stringOrNull(log.id),
      recipient: stringOrNull(data.recipient),
      occurredAt: String(log.time ?? outer.datetime),
      permanent: data.errorType === 'hard',
      reason: type === 'bounced' ? stringOrNull(data.smtpStatus) : null,
    };
  });
}

/** Oracle only starts to send after someone has opened this address. */
async function confirmSubscription(address: string): Promise<void> {
  const url = URL.canParse(address) ? new URL(address) : null;
  const isOracle =
    url?.protocol === 'https:' && url.port === '' && url.hostname.endsWith('.oraclecloud.com');
  if (!isOracle) throw new InvalidWebhookError('Unexpected confirmation address');
  const signal = AbortSignal.timeout(4000);
  const response = await fetch(url, { redirect: 'error', signal });
  if (!response.ok) throw new Error(`Oracle did not confirm the subscription: ${response.status}`);
}

function parseText(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    // A topic can carry any text, e.g. a test message from the Oracle console.
    return null;
  }
}

export const oracle = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config,
  credentials,
  webhook: {
    secret: 'generated',
    async receive({ headers, body }, secret) {
      verifyToken(headers, secret);
      const content = parseText(body);
      if (headers['x-oci-ns-messagetype'] === 'SubscriptionConfirmation') {
        const address =
          headers['x-oci-ns-confirmationurl'] ?? String(asRecord(content).ConfirmationURL);
        await confirmSubscription(address);
        return [];
      }
      return parseOracleLogs(content);
    },
  },
  create({
    config: { region, compartmentId },
    credentials: { tenancyId, userId, fingerprint, privateKey },
    options,
  }: ProviderContext<z.infer<typeof config>, z.infer<typeof credentials>>) {
    const key = createPrivateKey(privateKey);
    const keyId = `${tenancyId}/${userId}/${fingerprint}`;
    const submit = async (
      action: string,
      body: string | Uint8Array<ArrayBuffer>,
      contentType: string,
      headers: Record<string, string> = {},
    ) => {
      const url = new URL(
        `https://cell0.submit.email.${region}.oci.oraclecloud.com/20220926/actions/${action}`,
      );
      const { body: response } = await requestJson(
        {
          method: 'POST',
          url: url.href,
          headers: { ...headers, ...signOracleRequest(url, body, keyId, key, contentType) },
          body,
          timeoutMs: options.timeoutMs,
        },
        classifyOracle,
      );
      return {
        providerMessageId: stringOrNull(response.messageId),
        // A list of addresses from one operation, of objects from the other.
        rejectedRecipients: asList(response.suppressedRecipients).map((item) =>
          typeof item === 'string' ? item : String(asRecord(item).email),
        ),
      };
    };
    /** The JSON operation has no attachments. This one takes a complete MIME message. */
    const submitRaw = async (message: EmailMessage) => {
      const recipientList = [...message.to, ...message.cc, ...message.bcc];
      if (recipientList.some((address) => /[^\x21-\x7e]|,/.test(address))) {
        const text = 'Oracle takes attachments only for plain ASCII addresses';
        throw new ProviderError('invalid_recipient', text, 'non_ascii_address');
      }
      return submit('submitRawEmail', await toMime(message), 'message/rfc822', {
        'compartment-id': compartmentId,
        sender: message.from.email,
        recipients: recipientList.join(','),
      });
    };
    return {
      async send(message) {
        if (message.attachments?.length) return submitRaw(message);
        const body = JSON.stringify({
          messageId: message.messageId,
          sender: { senderAddress: message.from, compartmentId },
          recipients: {
            to: recipients(message.to),
            ...(message.cc.length > 0 && { cc: recipients(message.cc) }),
            ...(message.bcc.length > 0 && { bcc: recipients(message.bcc) }),
          },
          ...(message.replyTo.length > 0 && { replyTo: recipients(message.replyTo) }),
          subject: message.subject,
          ...(message.html !== undefined && { bodyHtml: message.html }),
          ...(message.text !== undefined && { bodyText: message.text }),
          ...(Object.keys(message.headers).length > 0 && { headerFields: message.headers }),
        });
        return submit('submitEmail', body, 'application/json');
      },
      // The submission API has no read-only operation. A test email is the only real check.
      verifyConnection: () => Promise.resolve('unsupported'),
    };
  },
});

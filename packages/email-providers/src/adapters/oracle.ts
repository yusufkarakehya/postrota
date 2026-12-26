import { createHash, createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { requestJson, stringOrNull, type HttpFailure } from '../http.js';
import type { ErrorCategory } from '../types.js';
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
  body: string,
  keyId: string,
  privateKey: KeyObject,
  date = new Date(),
): Record<string, string> {
  const signed: [string, string][] = [
    ['x-date', date.toUTCString()],
    ['(request-target)', `post ${url.pathname}`],
    ['host', url.host],
    ['content-type', 'application/json'],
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

// The JSON operation has no attachments. Oracle takes those only as a complete MIME message.
export const oracle = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: false },
  config,
  credentials,
  create({
    config: { region, compartmentId },
    credentials: { tenancyId, userId, fingerprint, privateKey },
    options,
  }: ProviderContext<z.infer<typeof config>, z.infer<typeof credentials>>) {
    const url = new URL(
      `https://cell0.submit.email.${region}.oci.oraclecloud.com/20220926/actions/submitEmail`,
    );
    const key = createPrivateKey(privateKey);
    const keyId = `${tenancyId}/${userId}/${fingerprint}`;
    return {
      async send(message) {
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
        const { body: response } = await requestJson(
          {
            method: 'POST',
            url: url.href,
            headers: signOracleRequest(url, body, keyId, key),
            body,
            timeoutMs: options.timeoutMs,
          },
          classifyOracle,
        );
        const suppressed = Array.isArray(response.suppressedRecipients)
          ? (response.suppressedRecipients as { email?: unknown }[])
          : [];
        return {
          providerMessageId: stringOrNull(response.messageId),
          rejectedRecipients: suppressed.map(({ email }) => String(email)),
        };
      },
      // The submission API has no read-only operation. A test email is the only real check.
      verifyConnection: () => Promise.resolve('unsupported'),
    };
  },
});

import { isIP } from 'node:net';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { checkMailbox, readMailbox, type MailboxSettings } from '../mailbox.js';
import { toMail } from '../mime.js';
import { resolveHost } from '../network.js';
import { ProviderError, type ErrorCategory } from '../types.js';
import { defineProvider, type ProviderContext } from './define.js';

const PUBLIC_PORTS = [25, 465, 587, 2465, 2525, 2587];

const hostName = z
  .string()
  .max(253)
  .regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i);
const portNumber = z.int().min(1).max(65535);

const config = z.strictObject({
  host: hostName,
  port: portNumber,
  /** tls: encrypted from the start (465). starttls: must upgrade (587). none: plain text. */
  security: z.enum(['tls', 'starttls', 'none']),
  /** Envelope sender. Servers return undeliverable emails to it instead of the visible sender. */
  bounceAddress: z.email().optional(),
  /** The mailbox that receives returned emails. Without it nobody notices them. */
  imapHost: hostName.optional(),
  imapPort: portNumber.default(993),
  imapSecurity: z.enum(['tls', 'starttls', 'none']).default('tls'),
  imapFolder: z.string().min(1).max(200).default('INBOX'),
});
const credentials = z.strictObject({
  username: z.string().max(500).default(''),
  password: z.string().max(5000).default(''),
  /** Empty when the mailbox has the same login as the SMTP server. */
  imapUsername: z.string().max(500).default(''),
  imapPassword: z.string().max(5000).default(''),
});

interface SmtpError extends Error {
  code?: string;
  command?: string;
  responseCode?: number;
}

/**
 * Nodemailer labels timeouts and dropped connections "CONN" even after the message body was sent,
 * so the caller tells us whether the server had asked for the body.
 */
export function classifySmtp(error: SmtpError, dataStarted: boolean): ProviderError {
  const { code = 'ESMTP', command = '', responseCode } = error;
  const fail = (category: ErrorCategory) =>
    new ProviderError(category, error.message, responseCode ? String(responseCode) : code);

  if (code === 'EAUTH') {
    return fail(responseCode && responseCode < 500 ? 'temporary' : 'authentication');
  }
  if (responseCode) {
    // A 4xx or 5xx answer is the server saying it did not take the message.
    if (responseCode < 500) return fail('temporary');
    if (command.startsWith('RCPT TO')) return fail('invalid_recipient');
    if (command.startsWith('MAIL FROM')) return fail('invalid_sender');
    return fail('permanent');
  }
  if (code === 'EENVELOPE') return fail('invalid_recipient');
  return fail(dataStarted ? 'unknown_outcome' : 'network_timeout');
}

export const genericSmtp = defineProvider({
  capabilities: { api: 'smtp', idempotent: false, attachments: true },
  config,
  credentials,
  hasMailbox: ({ imapHost }) => imapHost !== undefined,
  create({
    config: { host, port, security, bounceAddress, ...imap },
    credentials: { username, password, imapUsername, imapPassword },
    options,
  }: ProviderContext<z.infer<typeof config>, z.infer<typeof credentials>>) {
    const mailbox: MailboxSettings | null = imap.imapHost
      ? {
          host: imap.imapHost,
          port: imap.imapPort,
          security: imap.imapSecurity,
          folder: imap.imapFolder,
          username: imapUsername || username,
          password: imapPassword || password,
        }
      : null;
    async function withTransport<T>(
      use: (transport: ReturnType<typeof nodemailer.createTransport>) => Promise<T>,
    ): Promise<T> {
      if (!options.allowPrivateNetwork && !PUBLIC_PORTS.includes(port)) {
        throw new ProviderError('permanent', `Port ${port} is not an SMTP port`, 'port_blocked');
      }
      if (!options.allowPrivateNetwork && security === 'none') {
        const message = 'Unencrypted SMTP is only allowed inside a private network';
        throw new ProviderError('permanent', message, 'encryption_required');
      }
      const address = await resolveHost(host, options.allowPrivateNetwork);
      // 354 is the server asking for the body. The DATA command itself may be pipelined earlier.
      let dataStarted = false;
      const watch = (entry: { tnx?: string }, line?: unknown) => {
        if (entry.tnx === 'server' && String(line).startsWith('354')) dataStarted = true;
      };
      const ignore = () => undefined;
      const transport = nodemailer.createTransport({
        // The protocol log is the only place Nodemailer reveals its phase. Nothing is written.
        debug: true,
        logger: {
          level: ignore,
          trace: ignore,
          debug: watch,
          info: ignore,
          warn: ignore,
          error: ignore,
          fatal: ignore,
        },
        host: address,
        port,
        secure: security === 'tls',
        requireTLS: security === 'starttls',
        ignoreTLS: security === 'none',
        // Certificates are checked against the name, not the address we connect to.
        tls: isIP(host) ? {} : { servername: host },
        ...(username && { auth: { user: username, pass: password } }),
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: options.timeoutMs,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      let timer: NodeJS.Timeout | undefined;
      try {
        const deadline = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new ProviderError('unknown_outcome', 'SMTP session took too long')),
            options.timeoutMs * 2,
          );
        });
        return await Promise.race([use(transport), deadline]);
      } catch (error) {
        throw error instanceof ProviderError
          ? error
          : classifySmtp(error as SmtpError, dataStarted);
      } finally {
        clearTimeout(timer);
        transport.close();
      }
    }

    return {
      send: (message) =>
        withTransport(async (transport) => {
          const info = (await transport.sendMail({
            ...toMail(message),
            bcc: message.bcc,
            ...(bounceAddress && {
              envelope: {
                from: bounceAddress,
                to: [...message.to, ...message.cc, ...message.bcc],
              },
            }),
          })) as { messageId?: string; rejected?: (string | { address: string })[] };
          return {
            providerMessageId: info.messageId?.replace(/^<|>$/g, '') ?? null,
            rejectedRecipients: (info.rejected ?? []).map((rejected) =>
              typeof rejected === 'string' ? rejected : rejected.address,
            ),
          };
        }),
      verifyConnection: () =>
        withTransport(async (transport) => {
          await transport.verify();
          if (mailbox) await checkMailbox(mailbox, options);
          return 'ok' as const;
        }),
      ...(mailbox && { readBounces: (position) => readMailbox(mailbox, options, position) }),
    };
  },
});

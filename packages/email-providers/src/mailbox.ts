import { isIP } from 'node:net';
import { ImapFlow } from 'imapflow';
import PostalMime from 'postal-mime';
import { resolveHost } from './network.js';
import { ProviderError, type ProviderEvent } from './types.js';

const PUBLIC_PORTS = [143, 993];
const BATCH = 200;
/** Enough for the report. The original email behind it can be much longer. */
const MAX_BYTES = 256 * 1024;

export interface MailboxSettings {
  host: string;
  port: number;
  security: 'tls' | 'starttls' | 'none';
  folder: string;
  username: string;
  password: string;
}

/** The last message that was read. Its number only means something with the same `uidValidity`. */
export interface MailboxPosition {
  uidValidity: string;
  lastUid: number;
}

export interface MailboxResult {
  position: MailboxPosition;
  events: ProviderEvent[];
  /** There are more new messages than one call reads. */
  hasMore: boolean;
}

/** Statuses that say the address itself is wrong, not that its mailbox is full or we are blocked. */
const BAD_ADDRESS = /^5\.(1\.(1|2|3|6|10)|2\.1)$/;

const parseFields = (block: string) =>
  new Map(
    block
      .replace(/\n[ \t]+/g, ' ')
      .split('\n')
      .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
      .flatMap((match) => (match ? [[match[1]!.toLowerCase(), match[2]!.trim()] as const] : [])),
  );
/** Drops the type in front: `rfc822; a@b.com`, `smtp; 550 No such user`. */
const withoutType = (value = '') => value.replace(/^[^;]*;\s*/, '').trim();

/** Reads a delivery status notification (RFC 3464). Anything else gives an empty list. */
export async function parseBounce(source: Uint8Array, eventId: string): Promise<ProviderEvent[]> {
  const { attachments, date } = await PostalMime.parse(source, { attachmentEncoding: 'utf8' });
  const partOf = (type: RegExp) => {
    const content = attachments.find(({ mimeType }) => type.test(mimeType))?.content;
    return typeof content === 'string' ? content.replace(/\r\n/g, '\n') : '';
  };
  const original = partOf(
    /^(message\/(rfc822|global)|text\/rfc822-headers|message\/global-headers)$/i,
  );
  const messageId = parseFields(original.split('\n\n')[0]!)
    .get('message-id')
    ?.replace(/^<|>$/g, '');
  if (!messageId) return [];

  const sentAt = Date.parse(date ?? '');
  const occurredAt = new Date(Math.min(sentAt || Date.now(), Date.now())).toISOString();
  // The first block is about the message, each following one about a recipient.
  const blocks = partOf(/^message\/(global-)?delivery-status$/i)
    .trim()
    .split(/\n{2,}/)
    .slice(1);
  return blocks.flatMap((block, index) => {
    const fields = parseFields(block);
    const action = fields.get('action')?.toLowerCase();
    if (action !== 'failed' && action !== 'delayed') return [];
    const status = /^\d\.\d+\.\d+/.exec(fields.get('status') ?? '')?.[0] ?? '';
    const recipient = withoutType(
      fields.get('original-recipient') ?? fields.get('final-recipient'),
    );
    return {
      type: action === 'failed' ? ('bounced' as const) : ('deferred' as const),
      providerMessageId: messageId,
      emailId: null,
      eventId: `${eventId}/${index}`,
      recipient: recipient || null,
      occurredAt,
      permanent: BAD_ADDRESS.test(status),
      reason: withoutType(fields.get('diagnostic-code')) || status || null,
    };
  });
}

async function withMailbox<T>(
  { host, port, security, folder, username, password }: MailboxSettings,
  options: { allowPrivateNetwork: boolean; timeoutMs: number },
  use: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  if (!options.allowPrivateNetwork && !PUBLIC_PORTS.includes(port)) {
    throw new ProviderError('permanent', `Port ${port} is not an IMAP port`, 'port_blocked');
  }
  if (!options.allowPrivateNetwork && security === 'none') {
    const message = 'Unencrypted IMAP is only allowed inside a private network';
    throw new ProviderError('permanent', message, 'encryption_required');
  }
  const client = new ImapFlow({
    host: await resolveHost(host, options.allowPrivateNetwork),
    port,
    secure: security === 'tls',
    ...(security !== 'tls' && { doSTARTTLS: security === 'starttls' }),
    // Certificates are checked against the name, not the address we connect to.
    ...(!isIP(host) && { servername: host }),
    auth: { user: username, pass: password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: options.timeoutMs,
    greetingTimeout: options.timeoutMs,
    socketTimeout: options.timeoutMs,
  });
  // Without a listener, a connection that breaks between two commands would end the process.
  client.on('error', () => undefined);
  const timer = setTimeout(() => client.close(), options.timeoutMs * 4);
  try {
    await client.connect();
    // Read-only: nothing in the mailbox is marked, moved or deleted.
    await client.mailboxOpen(folder, { readOnly: true });
    return await use(client);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    const { authenticationFailed, responseText, message, code } = error as Error & {
      authenticationFailed?: boolean;
      responseText?: string;
      code?: string;
    };
    throw new ProviderError(
      authenticationFailed ? 'authentication' : 'network_timeout',
      `IMAP: ${responseText ?? message}`,
      code ?? null,
    );
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

export const checkMailbox = (
  settings: MailboxSettings,
  options: Parameters<typeof withMailbox>[1],
): Promise<void> => withMailbox(settings, options, () => Promise.resolve());

/** Without a known position it starts at the end: old messages are about emails of the past. */
export const readMailbox = (
  settings: MailboxSettings,
  options: Parameters<typeof withMailbox>[1],
  position: MailboxPosition | null,
): Promise<MailboxResult> =>
  withMailbox(settings, options, async (client) => {
    if (!client.mailbox) throw new Error('The folder could not be opened');
    const uidValidity = String(client.mailbox.uidValidity);
    const end = client.mailbox.uidNext - 1;
    if (position?.uidValidity !== uidValidity || position.lastUid >= end) {
      return { position: { uidValidity, lastUid: end }, events: [], hasMore: false };
    }
    const { lastUid } = position;
    const found = (await client.search({ uid: `${lastUid + 1}:${end}` }, { uid: true })) || [];
    const uids = found.sort((a, b) => a - b).slice(0, BATCH);
    const events: ProviderEvent[] = [];
    if (uids.length > 0) {
      const messages = await client.fetchAll(uids, { bodyStructure: true }, { uid: true });
      for (const { uid, bodyStructure } of messages) {
        // Personal emails in the same mailbox stay unread.
        if (bodyStructure?.type.toLowerCase() !== 'multipart/report') continue;
        const query = { source: { maxLength: MAX_BYTES } };
        const message = await client.fetchOne(uid, query, { uid: true });
        if (!message || !message.source) continue;
        // An unreadable message must not hold up the ones behind it.
        const bounces = await parseBounce(message.source, `${uidValidity}/${uid}`).catch(() => []);
        events.push(...bounces);
      }
    }
    const hasMore = found.length > uids.length;
    return { position: { uidValidity, lastUid: hasMore ? uids.at(-1)! : end }, events, hasMore };
  });

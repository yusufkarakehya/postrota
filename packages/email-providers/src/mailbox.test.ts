import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseBounce } from './mailbox.js';
import { PROVIDERS } from './registry.js';
import { InvalidWebhookError } from './types.js';

function report({ messageId = 'id-1@example.com', fields = '' } = {}): Buffer {
  const lines = `From: MAILER-DAEMON@mx.example.net
To: bounce@example.com
Subject: Undelivered Mail Returned to Sender
Date: Sat, 26 Dec 2026 10:00:00 +0000
MIME-Version: 1.0
Content-Type: multipart/report; report-type=delivery-status; boundary="b"

--b
Content-Type: text/plain

Your message could not be delivered.
--b
Content-Type: message/delivery-status

Reporting-MTA: dns; mx.example.net

Final-Recipient: rfc822; gone@example.net
Action: failed
Status: 5.1.1
Diagnostic-Code: smtp; 550 5.1.1 No such
 user here
${fields}
--b
Content-Type: message/rfc822

Subject: Hi
Message-ID:
 <${messageId}>

Message-ID: <fake@example.com>
--b--
`;
  return Buffer.from(lines.replaceAll('\n', '\r\n'));
}

describe('bounce reports', () => {
  it('name the original email and what happened to each recipient', async () => {
    const more = (status: string, action = 'failed') =>
      `\nOriginal-Recipient: rfc822;b@example.net\nFinal-Recipient: rfc822; x@y.net\nAction: ${action}\nStatus: ${status}\n`;
    const events = await parseBounce(
      report({ fields: more('5.2.2') + more('4.4.1', 'delayed') + more('2.0.0', 'relayed') }),
      '1/7',
    );
    expect(events).toEqual([
      {
        type: 'bounced',
        providerMessageId: 'id-1@example.com',
        emailId: null,
        eventId: '1/7/0',
        recipient: 'gone@example.net',
        occurredAt: '2026-12-26T10:00:00.000Z',
        permanent: true,
        reason: '550 5.1.1 No such user here',
      },
      // A full mailbox is no reason to block the address for good.
      expect.objectContaining({ type: 'bounced', recipient: 'b@example.net', permanent: false }),
      expect.objectContaining({ type: 'deferred', eventId: '1/7/2' }),
    ]);
  });

  it('are not found in other messages', async () => {
    const plain = Buffer.from('From: a@b.net\r\nSubject: Hi\r\n\r\nStatus: 5.1.1\r\n');
    expect(await parseBounce(plain, '1')).toEqual([]);
    // Long reports are cut off. The start of the original email is all that is needed.
    const long = report();
    const cut = long.indexOf('Message-ID: <fake');
    expect(await parseBounce(long.subarray(0, cut), '1')).toHaveLength(1);
    expect(await parseBounce(long.subarray(0, long.indexOf('Message-ID:')), '1')).toEqual([]);
  });
});

const closers: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  closers.splice(0).forEach((close) => close());
});

/** Just enough of an IMAP server for the commands that reading a mailbox needs. */
async function imap(messages: Map<number, Buffer>) {
  const commands: string[] = [];
  const server = createServer((socket) => {
    const write = (text: string) => socket.write(`${text}\r\n`);
    socket.on('error', () => undefined);
    write('* OK [CAPABILITY IMAP4rev1] ready');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      const lines = buffer.split('\r\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        const [tag, ...rest] = line.split(' ');
        const command = rest.join(' ');
        commands.push(command);
        const uids = [...messages.keys()];
        if (/^LOGIN/i.test(command) && !command.includes('right')) {
          write(`${tag} NO [AUTHENTICATIONFAILED] Wrong password`);
          continue;
        }
        if (/^CAPABILITY/i.test(command)) write('* CAPABILITY IMAP4rev1');
        if (/^LIST/i.test(command)) write('* LIST () "/" INBOX');
        if (/^EXAMINE/i.test(command)) {
          write(`* ${uids.length} EXISTS`);
          write('* OK [UIDVALIDITY 5] ok');
          write(`* OK [UIDNEXT ${Math.max(0, ...uids) + 1}] ok`);
        }
        const range = /^UID SEARCH.*?(\d+):(\d+)/i.exec(command);
        if (range) {
          const inside = uids.filter((uid) => uid >= Number(range[1]) && uid <= Number(range[2]));
          write(`* SEARCH ${inside.join(' ')}`);
        }
        const fetched = /^UID FETCH ([\d,:]+)/i.exec(command);
        if (fetched) {
          const wanted = fetched[1]!.split(',').flatMap((part) => {
            const [from, to = from] = part.split(':').map(Number);
            return uids.filter((uid) => uid >= from! && uid <= to!);
          });
          for (const uid of wanted) {
            const source = messages.get(uid)!;
            const isReport = source.includes('multipart/report');
            const text = '("text" "plain" NIL NIL NIL "7bit" 10 1)';
            const structure = isReport ? `(${text} "report" NIL NIL NIL)` : text;
            const start = `* ${uids.indexOf(uid) + 1} FETCH (UID ${uid}`;
            if (/BODYSTRUCTURE/i.test(command)) write(`${start} BODYSTRUCTURE ${structure})`);
            else {
              write(`${start} BODY[]<0> {${source.length}}`);
              socket.write(source);
              write(')');
            }
          }
        }
        write(`${tag} OK done`);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => server.close());
  return { commands, port: (server.address() as AddressInfo).port };
}

describe('the mailbox of Generic SMTP', () => {
  const settings = { host: '127.0.0.1', port: 1, security: 'none', imapHost: '127.0.0.1' };
  const open = (port: number, password = 'right', allowPrivateNetwork = true) =>
    PROVIDERS.generic_smtp.open(
      { ...settings, imapPort: port, imapSecurity: 'none' },
      { username: 'bounce', password },
      { allowPrivateNetwork, allowFake: false, timeoutMs: 2000 },
    );

  it('is read from the last position on, without touching it', async () => {
    const personal = Buffer.from('Subject: private\r\n\r\nx\r\n');
    const messages = new Map([[3, report()]]);
    const { port, commands } = await imap(messages);
    const provider = open(port);
    // What was there before is left alone.
    const first = await provider.readBounces!(null);
    expect(first).toEqual({
      position: { uidValidity: '5', lastUid: 3 },
      events: [],
      hasMore: false,
    });
    messages.set(4, personal).set(9, report({ messageId: 'id-2@example.com' }));
    const second = await provider.readBounces!(first.position);
    expect(second.position.lastUid).toBe(9);
    expect(second.events).toMatchObject([
      { type: 'bounced', providerMessageId: 'id-2@example.com', eventId: '5/9/0' },
    ]);
    expect((await provider.readBounces!(second.position)).events).toEqual([]);
    // The server has numbered its messages anew.
    expect((await provider.readBounces!({ uidValidity: '4', lastUid: 1 })).events).toEqual([]);

    const bodies = commands.filter((command) => /BODY(\.PEEK)?\[\]/i.test(command));
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatch(/^UID FETCH 9 .*BODY\.PEEK/i);
    expect(commands.some((command) => /^(SELECT|STORE|UID STORE|EXPUNGE)/i.test(command))).toBe(
      false,
    );
  });

  it('says why it cannot be read', async () => {
    const { port } = await imap(new Map());
    await expect(open(port, 'wrong').readBounces!(null)).rejects.toMatchObject({
      category: 'authentication',
    });
    await expect(open(1).readBounces!(null)).rejects.toMatchObject({ category: 'network_timeout' });
    await expect(open(port, 'right', false).readBounces!(null)).rejects.toMatchObject({
      code: 'port_blocked',
    });
  });

  it('is optional', () => {
    const { imapHost, ...smtpOnly } = settings;
    const options = { allowPrivateNetwork: true, allowFake: false, timeoutMs: 100 };
    expect(PROVIDERS.generic_smtp.hasMailbox(settings)).toBe(true);
    expect(PROVIDERS.generic_smtp.hasMailbox(smtpOnly)).toBe(false);
    expect(PROVIDERS.generic_smtp.open(smtpOnly, {}, options)).not.toHaveProperty('readBounces');
    expect(PROVIDERS.brevo.hasMailbox({})).toBe(false);
    expect(imapHost).toBeTruthy();
  });
});

describe('Oracle logs', () => {
  const webhook = PROVIDERS.oracle.webhook!;
  const basic = `Basic ${Buffer.from('postrota:s3cret').toString('base64')}`;
  const send = (body: unknown, headers: Record<string, string> = {}) =>
    webhook.receive(
      { headers: { authorization: basic, ...headers }, body: JSON.stringify(body) },
      's3cret',
    );
  // From the documentation of the service logs.
  const log = (data: object) => ({
    specversion: '1.0',
    type: 'com.oraclecloud.emaildelivery.emaildomain.outboundrelayed',
    time: '2021-02-20T09:01:40.000Z',
    id: 'log-1',
    data: { messageId: 'id-1@example.com', recipient: 'user@example.com', ...data },
  });

  it('become events', async () => {
    const event = { providerMessageId: 'id-1@example.com', eventId: 'log-1' };
    expect(await send(log({ action: 'relay', smtpStatus: '250 ok' }))).toMatchObject([
      { ...event, type: 'delivered', recipient: 'user@example.com', reason: null },
    ]);
    const hard = log({ action: 'bounce', errorType: 'hard', smtpStatus: '550 5.1.1 unknown' });
    const soft = log({ action: 'bounce', errorType: 'soft' });
    expect(
      await send([hard, soft, log({ action: 'accept' }), log({ action: 'new' })]),
    ).toMatchObject([
      { ...event, type: 'bounced', permanent: true, reason: '550 5.1.1 unknown' },
      { type: 'bounced', permanent: false },
    ]);
    expect(await send('hello')).toEqual([]);
  });

  it('need the secret, and confirm only at Oracle', async () => {
    await expect(send(log({}), { authorization: 'Bearer x' })).rejects.toThrow(InvalidWebhookError);
    const mock = vi.fn(() => Promise.resolve(new Response('ok')));
    vi.stubGlobal('fetch', mock);
    const confirm = (url: string) =>
      send(
        {},
        {
          'x-oci-ns-messagetype': 'SubscriptionConfirmation',
          'x-oci-ns-confirmationurl': url,
        },
      );
    for (const url of [
      'http://x.oraclecloud.com/',
      'https://oraclecloud.com.evil.com/',
      'https://169.254.169.254/',
      'nonsense',
    ]) {
      await expect(confirm(url)).rejects.toThrow('Unexpected confirmation address');
    }
    expect(mock).not.toHaveBeenCalled();
    expect(await confirm('https://notification.eu-frankfurt-1.oraclecloud.com/c?token=1')).toEqual(
      [],
    );
    expect(mock).toHaveBeenCalledOnce();
  });
});

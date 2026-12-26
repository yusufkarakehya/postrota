import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { SMTPServer, type SMTPServerOptions } from 'smtp-server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyBrevo } from './adapters/brevo.js';
import { classifySmtp } from './adapters/generic-smtp.js';
import { classifyResend } from './adapters/resend.js';
import { requestJson } from './http.js';
import { isPublicAddress } from './network.js';
import { PROVIDERS, type SupportedProviderType } from './registry.js';
import type { EmailMessage, ProviderOptions } from './types.js';

const OPTIONS: ProviderOptions = {
  allowPrivateNetwork: true,
  allowFake: true,
  timeoutMs: 400,
};
const MESSAGE: EmailMessage = {
  messageId: 'id-1@example.com',
  idempotencyKey: 'key-1',
  from: { email: 'noreply@example.com', name: 'Şirket "A"' },
  to: ['a@example.net', 'b@example.net'],
  cc: ['c@example.net'],
  bcc: ['secret@example.net'],
  replyTo: ['help@example.com'],
  subject: 'Hoş geldiniz',
  html: '<p>Merhaba</p>',
  text: 'Merhaba',
  headers: { 'X-Test': '1' },
};

const open = (
  type: SupportedProviderType,
  config: object,
  credentials: object,
  options: Partial<ProviderOptions> = {},
) => PROVIDERS[type].open(config, credentials, { ...OPTIONS, ...options });

/** Replaces fetch, so these tests can never reach a real provider. */
function mockFetch(status: number, body: object) {
  const mock = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));
  vi.stubGlobal('fetch', mock);
  return () => {
    const [url, init] = mock.mock.calls[0]!;
    return {
      url: url as string,
      headers: init!.headers as Record<string, string>,
      raw: init!.body as string,
      get body() {
        return JSON.parse(init!.body as string) as Record<string, unknown>;
      },
    };
  };
}

const closers: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  closers.splice(0).forEach((close) => close());
});

describe('Resend', () => {
  it('sends the documented request', async () => {
    const sent = mockFetch(200, { id: 'r-1' });
    const result = await open('resend', {}, { apiKey: 're_12345678' }).send(MESSAGE);
    expect(result.providerMessageId).toBe('r-1');
    expect(sent().url).toBe('https://api.resend.com/emails');
    expect(sent().headers).toMatchObject({
      Authorization: 'Bearer re_12345678',
      'Idempotency-Key': 'key-1',
    });
    expect(sent().body).toMatchObject({
      from: '"Şirket \\"A\\"" <noreply@example.com>',
      reply_to: ['help@example.com'],
      bcc: ['secret@example.net'],
    });
  });

  it.each([
    [429, 'daily_quota_exceeded', '', 'quota_exceeded'],
    [401, 'validation_error', 'API key is invalid', 'authentication'],
    [403, 'validation_error', 'The x.com domain is not verified', 'domain_verification'],
    [409, 'concurrent_idempotent_requests', '', 'unknown_outcome'],
    [429, 'rate_limit_exceeded', '', null],
  ])('classifies %i %s', (status, name, message, expected) => {
    expect(classifyResend({ status, code: name, body: { name, message } })).toBe(expected);
  });

  it('accepts a send-only key as a working connection', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        Response.json(
          {
            name: 'restricted_api_key',
            message: 'This API key is restricted to only send emails.',
          },
          { status: 401 },
        ),
      ),
    );
    expect(await open('resend', {}, { apiKey: 're_12345678' }).verifyConnection()).toBe('ok');
  });
});

describe('Brevo', () => {
  it('sends the documented request', async () => {
    const sent = mockFetch(201, { messageId: '<b-1@relay>' });
    const result = await open('brevo', {}, { apiKey: 'xkeysib-1' }).send(MESSAGE);
    expect(result.providerMessageId).toBe('<b-1@relay>');
    expect(sent().url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(sent().headers['api-key']).toBe('xkeysib-1');
    expect(sent().body).toMatchObject({
      sender: { email: 'noreply@example.com', name: 'Şirket "A"' },
      to: [{ email: 'a@example.net' }, { email: 'b@example.net' }],
      replyTo: { email: 'help@example.com' },
      htmlContent: '<p>Merhaba</p>',
    });
  });

  it('keeps its own tracking header when the message has one as well', async () => {
    const sent = mockFetch(201, {});
    const headers = { 'x-mailin-custom': 'other', 'X-Own': '1' };
    await open('brevo', {}, { apiKey: 'xkeysib-1' }).send({ ...MESSAGE, headers });
    expect(sent().body.headers).toEqual({
      'X-Own': '1',
      'X-Mailin-custom': MESSAGE.idempotencyKey,
    });
  });

  it('escapes text-only messages', async () => {
    const sent = mockFetch(201, {});
    const message = { ...MESSAGE };
    delete message.html;
    await open('brevo', {}, { apiKey: 'xkeysib-1' }).send({ ...message, text: '<b>&' });
    expect(sent().body.htmlContent).toContain('&lt;b&gt;&amp;');
  });

  it('classifies exhausted credits', () => {
    const code = 'not_enough_credits';
    const failure = { status: 400, code, body: { code, message: '' } };
    expect(classifyBrevo(failure)).toBe('quota_exceeded');
  });
});

describe('Oracle', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const fingerprint = Array(16).fill('ab').join(':');
  const config = { region: 'eu-frankfurt-1', compartmentId: 'ocid1.compartment.oc1..c' };
  const credentials = {
    tenancyId: 'ocid1.tenancy.oc1..t',
    userId: 'ocid1.user.oc1..u',
    fingerprint,
    privateKey: pem,
  };

  it('sends a correctly signed request', async () => {
    const sent = mockFetch(200, {
      messageId: 'id-1@example.com',
      suppressedRecipients: [{ email: 'b@example.net' }],
    });
    const result = await open('oracle', config, credentials).send(MESSAGE);
    expect(result.rejectedRecipients).toEqual(['b@example.net']);

    const { url, headers, raw } = sent();
    const host = 'cell0.submit.email.eu-frankfurt-1.oci.oraclecloud.com';
    expect(url).toBe(`https://${host}/20220926/actions/submitEmail`);
    const expected = [
      `x-date: ${headers['x-date']}`,
      '(request-target): post /20220926/actions/submitEmail',
      `host: ${host}`,
      'content-type: application/json',
      `content-length: ${Buffer.byteLength(raw)}`,
      `x-content-sha256: ${createHash('sha256').update(raw).digest('base64')}`,
    ].join('\n');
    const signature = /signature="([^"]+)"/.exec(headers.authorization!)![1]!;
    const key = createPublicKey(pem);
    expect(verify('RSA-SHA256', Buffer.from(expected), key, Buffer.from(signature, 'base64'))).toBe(
      true,
    );
    expect(headers.authorization).toContain(
      `keyId="ocid1.tenancy.oc1..t/ocid1.user.oc1..u/${fingerprint}"`,
    );
  });

  it('sends attachments as a complete MIME message that hides BCC', async () => {
    const sent = mockFetch(200, {
      messageId: 'id-1@example.com',
      suppressedRecipients: ['b@x.net'],
    });
    const file = { filename: 'ö.txt', contentType: 'text/plain', contentId: null };
    const message = { ...MESSAGE, attachments: [{ ...file, content: Buffer.from('hello') }] };
    const result = await open('oracle', config, credentials).send(message);
    expect(result).toEqual({
      providerMessageId: 'id-1@example.com',
      rejectedRecipients: ['b@x.net'],
    });

    const { url, headers, raw } = sent();
    const mime = Buffer.from(raw);
    expect(url).toContain('/20220926/actions/submitRawEmail');
    expect(headers).toMatchObject({
      'content-type': 'message/rfc822',
      'compartment-id': config.compartmentId,
      sender: MESSAGE.from.email,
      recipients: [...MESSAGE.to, ...MESSAGE.cc, ...MESSAGE.bcc].join(','),
      'x-content-sha256': createHash('sha256').update(mime).digest('base64'),
    });
    const text = mime.toString();
    expect(text).toContain(`Message-ID: <${MESSAGE.messageId}>`);
    expect(text).toContain(Buffer.from('hello').toString('base64'));
    for (const address of MESSAGE.bcc) expect(text).not.toContain(address);

    const strange = open('oracle', config, credentials).send({ ...message, to: ['ö@x.net'] });
    await expect(strange).rejects.toMatchObject({ category: 'invalid_recipient' });
  });

  it('does not let the region change the host', () => {
    const region = 'eu-frankfurt-1.evil.com/';
    expect(() => open('oracle', { ...config, region }, credentials)).toThrow();
  });
});

describe('HTTP outcomes', () => {
  async function categoryOf(handler: Parameters<typeof createServer>[1]) {
    const server: Server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    closers.push(() => {
      server.closeAllConnections();
      server.close();
    });
    return post((server.address() as AddressInfo).port);
  }
  const post = (port: number) =>
    requestJson(
      {
        method: 'POST',
        url: `http://127.0.0.1:${port}`,
        headers: {},
        body: '{}',
        timeoutMs: 300,
      },
      () => null,
    ).then(
      () => 'accepted',
      (error: { category: string }) => error.category,
    );

  it('is unknown when the connection breaks or times out after sending', async () => {
    expect(await categoryOf((request) => void request.socket.destroy())).toBe('unknown_outcome');
    expect(await categoryOf(() => undefined)).toBe('unknown_outcome');
  });

  it.each([
    [500, 'unknown_outcome'],
    [502, 'unknown_outcome'],
    [503, 'provider_unavailable'],
    [429, 'rate_limit'],
    [401, 'authentication'],
    [302, 'permanent'],
    [200, 'accepted'],
  ])('%i means %s', async (status, expected) => {
    expect(await categoryOf((_request, response) => void response.writeHead(status).end())).toBe(
      expected,
    );
  });

  it('is certain when nothing was listening', async () => {
    const server = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    expect(await post(port)).toBe('network_timeout');
  });
});

describe('Generic SMTP', () => {
  const sockets = new Map<number, Socket>();
  async function smtp(options: SMTPServerOptions = {}) {
    const received: string[] = [];
    const server = new SMTPServer({
      authOptional: true,
      disabledCommands: ['STARTTLS'],
      onData(stream, _session, callback) {
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('end', () => {
          received.push(Buffer.concat(chunks).toString());
          callback();
        });
      },
      ...options,
    });
    server.on('error', () => undefined);
    server.server.on('connection', (socket: Socket) => sockets.set(socket.remotePort!, socket));
    await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve));
    closers.push(() => void server.close());
    const { port } = server.server.address() as AddressInfo;
    return { received, config: { host: '127.0.0.1', port, security: 'none' } };
  }
  const refuse = (code: number) => Object.assign(new Error('refused'), { responseCode: code });

  it('delivers a message without exposing BCC', async () => {
    const { received, config } = await smtp();
    const provider = open('generic_smtp', config, {});
    expect(await provider.verifyConnection()).toBe('ok');
    const result = await provider.send(MESSAGE);
    expect(result).toEqual({ providerMessageId: 'id-1@example.com', rejectedRecipients: [] });
    expect(received[0]).toContain('Message-ID: <id-1@example.com>');
    expect(received[0]).toContain('X-Test: 1');
    expect(received[0]).not.toContain('secret@example.net');
  });

  it('lets undeliverable emails return to another address', async () => {
    const senders: string[] = [];
    const { received, config } = await smtp({
      onMailFrom: ({ address }, _session, callback) => {
        senders.push(address);
        callback();
      },
    });
    const settings = { ...config, bounceAddress: 'bounce@example.com' };
    await open('generic_smtp', settings, {}).send(MESSAGE);
    expect(senders).toEqual(['bounce@example.com']);
    expect(received[0]).toMatch(/^From: .*<noreply@example\.com>/m);
  });

  it('reports recipients that were refused individually', async () => {
    const { config } = await smtp({
      onRcptTo: ({ address }, _session, callback) =>
        callback(address.startsWith('b@') ? refuse(550) : null),
    });
    const result = await open('generic_smtp', config, {}).send(MESSAGE);
    expect(result.rejectedRecipients).toEqual(['b@example.net']);
  });

  it.each<[string, SMTPServerOptions, string]>([
    ['every recipient refused', { onRcptTo: (_a, _s, cb) => cb(refuse(550)) }, 'invalid_recipient'],
    ['greylisting', { onRcptTo: (_a, _s, cb) => cb(refuse(451)) }, 'temporary'],
    ['sender refused', { onMailFrom: (_a, _s, cb) => cb(refuse(553)) }, 'invalid_sender'],
    [
      'content refused',
      { onData: (stream, _s, cb) => void stream.resume().on('end', () => cb(refuse(554))) },
      'permanent',
    ],
    ['no answer after the body', { onData: (stream) => void stream.resume() }, 'unknown_outcome'],
    [
      'connection lost after the body',
      {
        onData: (stream, session) =>
          void stream.resume().on('end', () => sockets.get(session.remotePort)?.destroy()),
      },
      'unknown_outcome',
    ],
    ['no answer before the body', { onMailFrom: () => undefined }, 'network_timeout'],
  ])('%s', async (_name, options, category) => {
    const { config } = await smtp(options);
    await expect(open('generic_smtp', config, {}).send(MESSAGE)).rejects.toMatchObject({
      category,
    });
  });

  it('classifies refused logins and connections', () => {
    const error = (fields: object) => Object.assign(new Error('x'), fields);
    const category = (fields: object, dataStarted = false) =>
      classifySmtp(error(fields), dataStarted).category;
    expect(category({ code: 'EAUTH', responseCode: 535 })).toBe('authentication');
    expect(category({ code: 'ETIMEDOUT', command: 'CONN' })).toBe('network_timeout');
    expect(category({ code: 'ETIMEDOUT', command: 'CONN' }, true)).toBe('unknown_outcome');
  });

  it('refuses private targets and unusual ports', async () => {
    const send = (host: string, port: number, security = 'starttls') =>
      open('generic_smtp', { host, port, security }, {}, { allowPrivateNetwork: false }).send(
        MESSAGE,
      );
    await expect(send('127.0.0.1', 25)).rejects.toMatchObject({ code: 'private_address' });
    await expect(send('localhost', 587)).rejects.toMatchObject({ code: 'private_address' });
    await expect(send('127.0.0.1', 6379)).rejects.toMatchObject({ code: 'port_blocked' });
    await expect(send('8.8.8.8', 25, 'none')).rejects.toMatchObject({
      code: 'encryption_required',
    });
  });
});

it.each([
  ['8.8.8.8', true],
  ['2606:4700::1111', true],
  ['10.1.2.3', false],
  ['169.254.169.254', false],
  ['100.64.0.1', false],
  ['::1', false],
  ['fd00::1', false],
  ['::ffff:10.0.0.1', false],
  ['64:ff9b::a00:1', false],
  ['2002:a00:1::', false],
])('isPublicAddress(%s) is %s', (address, expected) => {
  expect(isPublicAddress(address)).toBe(expected);
});

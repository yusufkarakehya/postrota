import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EmailApiError, EmailClient, EmailConnectionError, verifyWebhook } from './index.js';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}
type Answer = { status: number; body?: object; headers?: Record<string, string> } | 'hang' | 'drop';

let server: Server;
let baseUrl: string;
let answers: Answer[];
let seen: Seen[];

beforeEach(async () => {
  [answers, seen] = [[], []];
  server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString()));
    request.on('end', () => {
      const { method, url, headers } = request;
      const body = JSON.parse(text || '{}') as Record<string, unknown>;
      seen.push({ method: method!, url: url!, headers, body });
      const answer = answers.shift() ?? { status: 202, body: { id: '1', status: 'queued' } };
      if (answer === 'hang') return;
      if (answer === 'drop') return request.socket.destroy();
      response.writeHead(answer.status, answer.headers).end(JSON.stringify(answer.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

const client = (options = {}) =>
  new EmailClient({ apiKey: 'prt_test', baseUrl, timeoutMs: 300, ...options });
const EMAIL = { from: 'a@example.com', to: 'b@example.net', subject: 'S', text: 'T' };
const failure = (status: number, code: string, headers = {}) => ({
  status,
  headers,
  body: { error: { code, message: 'No', requestId: 'r-1' } },
});

describe('send', () => {
  it('sends the key, the content and Base64 attachments', async () => {
    const attachments = [
      { filename: 'a.txt', contentType: 'text/plain', content: new TextEncoder().encode('hey') },
    ];
    const scheduledAt = new Date('2026-12-30T10:00:00Z');
    const result = await client().send(
      { ...EMAIL, attachments, scheduledAt },
      { idempotencyKey: 'order-1' },
    );
    expect(result).toEqual({ id: '1', status: 'queued' });
    expect(seen[0]).toMatchObject({
      method: 'POST',
      url: '/v1/emails',
      headers: { authorization: 'Bearer prt_test', 'idempotency-key': 'order-1' },
      body: {
        ...EMAIL,
        scheduledAt: scheduledAt.toISOString(),
        attachments: [{ content: 'aGV5' }],
      },
    });
  });

  it.each<[string, Answer]>([
    ['a dropped connection', 'drop'],
    ['no answer', 'hang'],
    ['a server error', failure(503, 'service_unavailable', { 'retry-after': '0' })],
    ['a rate limit', failure(429, 'rate_limited', { 'retry-after': '0' })],
  ])('repeats after %s with the same key', async (_name, answer) => {
    answers = [answer];
    await client().send(EMAIL);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.headers['idempotency-key']).toBe(seen[0]!.headers['idempotency-key']);
    await client().send(EMAIL);
    expect(seen[2]!.headers['idempotency-key']).not.toBe(seen[0]!.headers['idempotency-key']);
  });

  it('does not repeat what cannot pass', async () => {
    answers = [failure(429, 'quota_exceeded', { 'retry-after': '5000' })];
    const error = await client()
      .send(EMAIL)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EmailApiError);
    expect(error).toMatchObject({ code: 'quota_exceeded', status: 429, requestId: 'r-1' });
    expect(seen).toHaveLength(1);
  });

  it('gives up after the allowed attempts', async () => {
    answers = ['drop', 'drop'];
    await expect(client({ maxRetries: 1 }).send(EMAIL)).rejects.toThrow(EmailConnectionError);
    expect(seen).toHaveLength(2);
  });

  it('can be aborted', async () => {
    answers = ['hang'];
    const signal = AbortSignal.timeout(50);
    await expect(client().send(EMAIL, { signal })).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(seen).toHaveLength(1);
  });

  it('does not follow redirects with the key', async () => {
    answers = [{ status: 307, headers: { location: 'http://127.0.0.1:1/' } }];
    await expect(client({ maxRetries: 0 }).send(EMAIL)).rejects.toThrow(EmailConnectionError);
  });
});

describe('listAll', () => {
  it('keeps the filters and yields emails in page order', async () => {
    answers = [
      { status: 200, body: { data: [{ id: '1' }, { id: '2' }], nextCursor: 'a/b' } },
      { status: 200, body: { data: [{ id: '3' }], nextCursor: null } },
    ];
    const signal = new AbortController().signal;
    const emails = client().listAll({ status: 'failed', to: EMAIL.to, limit: 2, signal });
    expect(seen).toHaveLength(0);
    const ids = [];
    for await (const email of emails) ids.push(email.id);
    expect(ids).toEqual(['1', '2', '3']);
    const path = '/v1/emails?status=failed&to=b%40example.net&limit=2';
    expect(seen.map(({ url }) => url)).toEqual([path, path + '&cursor=a%2Fb']);
  });

  it('stops before requesting another page on break', async () => {
    answers = [{ status: 200, body: { data: [{ id: '1' }], nextCursor: 'next' } }];
    for await (const email of client().listAll()) {
      expect(email.id).toBe('1');
      break;
    }
    expect(seen).toHaveLength(1);
  });

  it('can abort a pending page request', async () => {
    answers = ['hang'];
    const emails = client().listAll({ signal: AbortSignal.timeout(50) });
    await expect(emails.next()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(seen).toHaveLength(1);
  });
});

it('sends batches and reads emails and templates', async () => {
  const results = [{ id: '1', status: 'queued' }, { error: { code: 'x', message: 'y' } }];
  answers = [{ status: 202, body: { data: results } }];
  expect(await client().sendBatch([EMAIL, EMAIL])).toEqual(results);
  await client().get('a/b');
  await client().list({ status: 'failed', limit: 5 });
  await client().templates.get('welcome');
  expect(seen.slice(1).map(({ url }) => url)).toEqual([
    '/v1/emails/a%2Fb',
    '/v1/emails?status=failed&limit=5',
    '/v1/templates/welcome',
  ]);
});

it('refuses to run without its settings or in a browser', () => {
  expect(() => client({ apiKey: undefined })).toThrow('apiKey');
  expect(() => client({ baseUrl: 'x' })).toThrow('baseUrl');
  Object.assign(globalThis, { document: {} });
  expect(() => client()).toThrow('server');
  Reflect.deleteProperty(globalThis, 'document');
});

it('checks webhooks', () => {
  const key = Buffer.from('secret-secret-secret');
  const body = '{"id":"e","type":"email.delivered"}';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', key).update(`m.${timestamp}.${body}`).digest('base64');
  const headers = {
    'webhook-id': 'm',
    'webhook-timestamp': timestamp,
    'webhook-signature': `v1,${signature}`,
  };
  const secret = `whsec_${key.toString('base64')}`;
  expect(verifyWebhook(body, headers, secret).type).toBe('email.delivered');
  expect(() => verifyWebhook(`${body} `, headers, secret)).toThrow('signature');
  expect(() => verifyWebhook(body, { ...headers, 'webhook-timestamp': '1' }, secret)).toThrow(
    'old',
  );
  expect(() => verifyWebhook(body, {}, secret)).toThrow('missing');
});

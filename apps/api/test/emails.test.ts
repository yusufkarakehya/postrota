import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson, parseFrom } from '../src/emails/emails.service.js';
import { DnsResolver } from '../src/infra/dns-resolver.js';
import { Harness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await Harness.start();
});
afterAll(() => h.stop());

const tenant = () => h.tenant();
let t: Awaited<ReturnType<Harness['tenant']>>;
beforeEach(async () => {
  t = await tenant();
});

const EMAIL = {
  from: 'noreply@example.com',
  to: 'a@example.net',
  subject: 'Hi',
  text: 'code 4711',
};
const send = (body: object = {}, idempotencyKey?: string, key = t.key) =>
  h.call('post', '/v1/emails', {
    token: key,
    body: { ...EMAIL, ...body },
    ...(idempotencyKey && { idempotencyKey }),
  });

describe('POST /v1/emails', () => {
  it('queues the email together with its outbox event', async () => {
    const response = await send({ cc: ['b@Example.NET'], priority: 'high' });
    expect(response.status).toBe(202);
    expect(response.body).toEqual({ id: response.body.id, status: 'queued' });
    const { email, events } = await h.db.withTenant(t.orgId, async (tx) => ({
      email: await tx.email.findFirstOrThrow(),
      events: await tx.outboxEvent.findMany(),
    }));
    expect(email).toMatchObject({
      fromName: 'Postrota',
      to: ['a@example.net'],
      cc: ['b@example.net'],
    });
    expect(events).toMatchObject([
      {
        aggregateId: email.id,
        payload: { priority: 'high', dueAt: email.nextActionAt!.getTime() },
      },
    ]);
  });

  it('never returns the body', async () => {
    const { id } = (await send()).body;
    for (const path of ['/v1/emails', `/v1/emails/${id}`]) {
      const response = await h.call('get', path, { token: t.key });
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.body)).not.toContain('4711');
    }
  });

  it.each<[string, object]>([
    ['no body', { text: undefined }],
    ['no recipient', { to: [] }],
    ['invalid recipient', { to: 'a@example.net\r\nBcc: x@example.net' }],
    ['line break in subject', { subject: 'Hi\r\nBcc: x@example.net' }],
    ['line break in sender name', { from: 'A\nB <noreply@example.com>' }],
    ['reserved header', { headers: { Bcc: 'x@example.net' } }],
    ['line break in header', { headers: { 'X-A': 'a\r\nBcc: x@example.net' } }],
    ['too many recipients', { to: Array.from({ length: 51 }, (_, i) => `u${i}@example.net`) }],
    ['oversized metadata', { metadata: { a: 'x'.repeat(5000) } }],
    ['unknown field', { fromm: 'x' }],
  ])('rejects %s', async (_name, body) => {
    const response = await send(body);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('validation_failed');
  });

  it('counts recipients across to, cc and bcc', async () => {
    const list = (prefix: string) =>
      Array.from({ length: 20 }, (_, i) => `${prefix}${i}@example.net`);
    expect((await send({ to: list('a'), cc: list('b'), bcc: list('c') })).status).toBe(400);
  });

  it('is refused while the project is paused', async () => {
    const path = `${t.path}/projects/${t.project.id}`;
    await h.call('patch', path, { token: t.token, body: { status: 'paused' } });
    expect((await send()).body.error.code).toBe('project_paused');
  });

  it('needs the right scope', async () => {
    const { key } = await t.post(`/projects/${t.project.id}/api-keys`, {
      name: 'R',
      scopes: ['emails:read'],
    });
    expect((await send({}, undefined, key)).body.error.code).toBe('insufficient_scope');
  });
});

describe('senders', () => {
  const refused = async (body: object = {}) => (await send(body)).body.error?.code;

  it('must exist, be assigned to the project and have a verified domain', async () => {
    expect(await refused({ from: 'ceo@example.com' })).toBe('sender_not_allowed');
    expect(await refused({ from: 'noreply@evil.com' })).toBe('sender_not_allowed');
    await t.put(`/projects/${t.project.id}/senders`, []);
    expect(await refused()).toBe('sender_not_allowed');
    await t.put(`/projects/${t.project.id}/senders`, [t.sender.id]);
    expect((await send()).status).toBe(202);
    await h.db.withTenant(t.orgId, (tx) => tx.domain.updateMany({ data: { verifiedAt: null } }));
    expect(await refused()).toBe('sender_not_allowed');
  });
});

describe('Idempotency-Key', () => {
  it('returns the first email for repeated and simultaneous requests', async () => {
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 8 }, () => send({}, key)));
    responses.push(await send({}, key));
    expect(responses.map(({ status }) => status)).toEqual(Array(9).fill(202));
    expect(new Set(responses.map(({ body }) => body.id)).size).toBe(1);
    const events = await h.db.withTenant(t.orgId, (tx) => tx.outboxEvent.count());
    expect(events).toBe(1);
  });

  it('rejects a different request, and belongs to one project', async () => {
    const key = randomUUID();
    const first = await send({}, key);
    expect((await send({ subject: 'Other' }, key)).body.error.code).toBe('idempotency_conflict');
    const other = await tenant();
    const second = await send({}, key, other.key);
    expect(second.status).toBe(202);
    expect(second.body.id).not.toBe(first.body.id);
  });
});

describe('cancel and read', () => {
  it('cancels only emails that are still waiting', async () => {
    const { id } = (await send()).body;
    const cancel = () => h.call('post', `/v1/emails/${id}/cancel`, { token: t.key });
    expect((await cancel()).body).toEqual({ id, status: 'cancelled' });
    expect((await cancel()).body.error.code).toBe('not_cancellable');
  });

  it("does not expose another project's emails", async () => {
    const { id } = (await send()).body;
    const other = await tenant();
    const token = other.key;
    expect((await h.call('get', `/v1/emails/${id}`, { token })).status).toBe(404);
    expect((await h.call('post', `/v1/emails/${id}/cancel`, { token })).status).toBe(404);
    expect((await h.call('get', '/v1/emails', { token })).body.data).toEqual([]);
  });

  it('filters by status and recipient', async () => {
    await send();
    await send({ to: 'z@example.net' });
    const list = async (query: string) =>
      (await h.call('get', `/v1/emails?${query}`, { token: t.key })).body.data;
    expect(await list('to=z@example.net')).toHaveLength(1);
    expect(await list('status=queued')).toHaveLength(2);
    expect(await list('status=accepted')).toHaveLength(0);
  });
});

describe('providers', () => {
  const secret = 're_super_secret_key';
  const create = (body: object) =>
    h.call('post', `${t.path}/providers`, { token: t.token, body: { name: 'New', ...body } });

  it('store credentials encrypted and never return them', async () => {
    const created = await create({ type: 'resend', credentials: { apiKey: secret } });
    expect(created.status).toBe(201);
    const list = await h.call('get', `${t.path}/providers`, { token: t.token });
    const audit = await h.call('get', `${t.path}/audit-logs`, { token: t.token });
    expect(JSON.stringify([created.body, list.body, audit.body])).not.toContain(secret);
    const row = await h.db.withTenant(t.orgId, (tx) =>
      tx.providerCredential.findUniqueOrThrow({ where: { providerId: created.body.id } }),
    );
    expect(Buffer.from(row.ciphertext).toString('latin1')).not.toContain(secret);
  });

  it('name the wrong field without repeating its value', async () => {
    const response = await create({ type: 'resend', credentials: { apiKey: `${secret}\n` } });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain('credentials.apiKey');
    expect(JSON.stringify(response.body)).not.toContain(secret);
  });

  it('do not let stored SMTP passwords be sent to another server', async () => {
    const config = { host: 'smtp.example.com', port: 587, security: 'starttls' };
    const credentials = { username: 'u', password: 'p' };
    const { id } = (await create({ type: 'generic_smtp', config, credentials })).body;
    const update = (body: object) =>
      h.call('patch', `${t.path}/providers/${id}`, { token: t.token, body });
    const moved = { ...config, host: 'evil.example.net' };
    expect((await update({ config: moved })).status).toBe(400);
    expect((await update({ config: moved, credentials })).status).toBe(200);
    expect((await update({ priority: 5 })).body.priority).toBe(5);
  });

  it('do not let a stored Postal key be sent to another server', async () => {
    const credentials = { apiKey: 'postal-key-1' };
    const config = { url: 'https://postal.example.com' };
    const { id } = (await create({ type: 'postal', config, credentials })).body;
    const moved = { config: { url: 'https://evil.example.net' } };
    expect((await t.manage.patch(`/providers/${id}`, moved)).status).toBe(400);
  });

  it('can be tested, and a refusal is part of the answer', async () => {
    const path = `${t.path}/providers/${t.provider.id}`;
    const test = (to: string) =>
      h.call('post', `${path}/test-email`, { token: t.token, body: { senderId: t.sender.id, to } });
    expect((await h.call('post', `${path}/verify`, { token: t.token })).body.status).toBe('ok');
    expect((await test('me@example.net')).body.status).toBe('accepted');
    expect((await test('invalid-recipient@example.net')).body).toMatchObject({
      status: 'failed',
      error: { category: 'invalid_recipient' },
    });
  });

  it('and senders of another organization cannot be assigned', async () => {
    const other = await tenant();
    const base = `/projects/${t.project.id}`;
    expect((await t.put(`${base}/providers`, [other.provider.id])).status).toBe(404);
    expect((await t.put(`${base}/senders`, [other.sender.id])).status).toBe(404);
    const domain = `/domains/${t.domain.id}/providers`;
    expect((await t.put(domain, [other.provider.id])).status).toBe(404);
  });

  it('are not manageable by developers', async () => {
    const { token } = await h.createUser({ orgId: t.orgId, role: 'developer' });
    const path = `${t.path}/providers`;
    expect((await h.call('get', path, { token })).status).toBe(200);
    const body = { name: 'X', type: 'fake' };
    expect((await h.call('post', path, { token, body })).status).toBe(403);
  });
});

it('verifies a domain through its TXT record', async () => {
  const domain = await t.post('/domains', { name: 'New.Example.org.' });
  const { name, value } = domain.verificationRecord as { name: string; value: string };
  expect(name).toBe('_postrota.new.example.org');
  const txt = vi.spyOn(h.app.get(DnsResolver), 'txt');
  const verify = () => h.call('post', `${t.path}/domains/${domain.id}/verify`, { token: t.token });
  txt.mockResolvedValueOnce(['something else']);
  expect((await verify()).status).toBe(409);
  txt.mockResolvedValueOnce(['v=spf1 -all', value]);
  expect((await verify()).body.verifiedAt).not.toBeNull();
  expect(txt).toHaveBeenCalledWith(name);
  txt.mockRestore();
});

it('parses senders and hashes requests independently of key order', () => {
  expect(parseFrom('a@B.com')).toEqual({ email: 'a@b.com', name: null });
  expect(parseFrom('Ali Veli <a@b.com>')).toEqual({ email: 'a@b.com', name: 'Ali Veli' });
  expect(parseFrom('"Veli, Ali" <a@b.com>')).toEqual({ email: 'a@b.com', name: 'Veli, Ali' });
  for (const bad of ['', 'a', 'A <a@b.com> <c@d.com>', 'A <a@b.com>, c@d.com']) {
    expect(() => parseFrom(bad), bad).toThrow();
  }
  expect(canonicalJson({ b: 1, a: { d: 1, c: [2, 1] } })).toBe(
    canonicalJson({ a: { c: [2, 1], d: 1 }, b: 1 }),
  );
});

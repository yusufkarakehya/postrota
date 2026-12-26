import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachmentContext, openContent } from '@postrota/shared';
import { csvCell } from '../src/emails/manage-emails.service.js';
import { Harness, keyring } from './harness.js';

let h: Harness;
let t: Awaited<ReturnType<Harness['tenant']>>;
beforeAll(async () => {
  h = await Harness.start();
});
afterAll(() => h.stop());
beforeEach(async () => {
  t = await h.tenant();
});

const storedEmail = (id: string) =>
  h.db
    .withTenant(t.orgId, (tx) =>
      tx.email.findUniqueOrThrow({ where: { id }, include: { attachments: true } }),
    )
    .then((email) => ({ ...email, ...openContent(keyring, email) }));
const setStatus = (id: string, status: 'failed' | 'unknown' | 'delivered') =>
  h.db.withTenant(t.orgId, (tx) =>
    tx.email.update({ where: { id }, data: { status, nextActionAt: null } }),
  );

describe('project quota', () => {
  it('lets exactly the allowed number through when requests arrive together', async () => {
    await t.manage.patch(`/projects/${t.project.id}`, { dailyQuota: 5 });
    const results = await Promise.all(Array.from({ length: 12 }, () => t.send()));
    expect(results.filter(({ status }) => status === 202)).toHaveLength(5);
    const refused = results.find(({ status }) => status === 429)!;
    expect(refused.body.error).toMatchObject({ code: 'quota_exceeded', details: { limit: 5 } });
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(await h.db.withTenant(t.orgId, (tx) => tx.outboxEvent.count())).toBe(5);
    const usage = (await t.api('get', '/v1/usage')).body.data;
    expect(usage[0]).toMatchObject({ period: 'day', used: 5, limit: 5 });
  });

  it('counts recipients, and a repeated request only once', async () => {
    const key = randomUUID();
    const body = { to: ['a@example.net', 'b@example.net'], cc: ['c@example.net'] };
    await t.send(body, key);
    await t.send(body, key);
    expect((await t.api('get', '/v1/usage')).body.data[0]!.used).toBe(3);
  });
});

describe('options of a request', () => {
  it('schedules an email and refuses dates that are too far away', async () => {
    const scheduledAt = new Date(Date.now() + 3_600_000).toISOString();
    const { body } = await t.send({ scheduledAt });
    expect(body.status).toBe('scheduled');
    const event = await h.db.withTenant(t.orgId, (tx) => tx.outboxEvent.findFirstOrThrow());
    expect(event.availableAt.toISOString()).toBe(scheduledAt);
    const late = new Date(Date.now() + 31 * 86_400_000).toISOString();
    expect((await t.send({ scheduledAt: late })).status).toBe(400);
    expect((await t.api('post', `/v1/emails/${body.id}/cancel`)).body.status).toBe('cancelled');
  });

  it('stores attachments and limits their size', async () => {
    const file = (size: number) => ({
      filename: 'a.pdf',
      contentType: 'application/pdf',
      content: Buffer.alloc(size, 'x').toString('base64'),
    });
    const { status, body } = await t.send({ attachments: [file(2_000_000)] });
    expect(status).toBe(202);
    const { messageId, attachments, contentCiphertext } = await storedEmail(body.id);
    expect(attachments).toMatchObject([{ size: 2_000_000 }]);
    const [{ keyVersion, content: ciphertext }] = attachments as [(typeof attachments)[number]];
    // Neither the attachment nor the body can be read without the key.
    expect(Buffer.from(ciphertext).includes('xxxx')).toBe(false);
    expect(Buffer.from(contentCiphertext!).includes('4711')).toBe(false);
    const opened = keyring.decryptBytes({ keyVersion, ciphertext }, attachmentContext(messageId));
    expect(opened).toEqual(Buffer.alloc(2_000_000, 'x'));
    const large = await t.send({ attachments: [file(6_000_000), file(5_000_000)] });
    expect(large.body.error.code).toBe('payload_too_large');
    const bad = { ...file(1), filename: '../a' };
    expect((await t.send({ attachments: [bad] })).status).toBe(400);
  });

  it('accepts large bodies only with an API key', async () => {
    const body = { text: 'x'.repeat(1_500_000) };
    const response = await h.call('post', '/v1/emails', { body });
    expect(response.status).toBe(413);
  });

  it('allows only providers of the project', async () => {
    expect((await t.send({ providerId: t.provider.id })).status).toBe(202);
    const other = await h.tenant();
    expect((await t.send({ providerId: other.provider.id })).status).toBe(400);
  });

  it('gives every email of a batch its own result', async () => {
    const good = { from: 'noreply@example.com', to: 'a@example.net', subject: 'S', text: 'T' };
    const emails = [good, { ...good, from: 'x@evil.com' }, good];
    const { status, body } = await t.api('post', '/v1/emails/batch', { emails });
    expect(status).toBe(202);
    expect(body.data).toMatchObject([
      { status: 'queued' },
      { error: { code: 'sender_not_allowed' } },
      { status: 'queued' },
    ]);
  });
});

describe('suppression list', () => {
  it('stops an email, and knows projects and categories', async () => {
    const add = (body: object) => t.manage.post('/suppressions', body);
    expect((await add({ emails: ['A@Example.net', 'b@example.net'] })).body).toEqual({ added: 2 });
    expect((await add({ emails: ['a@example.net'] })).body).toEqual({ added: 0 });
    const refused = await t.send({ to: ['a@example.net', 'c@example.net'] });
    expect(refused.status).toBe(422);
    expect(refused.body.error.details).toEqual({ recipients: ['a@example.net'] });

    await add({ emails: ['m@example.net'], category: 'marketing' });
    expect((await t.send({ to: 'm@example.net' })).status).toBe(202);
    expect((await t.send({ to: 'm@example.net', category: 'marketing' })).status).toBe(422);

    const { data } = (await t.manage.get('/suppressions?search=b@')).body;
    expect(data).toHaveLength(1);
    expect((await t.manage.delete(`/suppressions/${data[0]!.id}`)).status).toBe(204);
    expect((await t.send({ to: 'b@example.net' })).status).toBe(202);
  });
});

describe('marketing emails', () => {
  it('carry a working unsubscribe link', async () => {
    const marketing = { category: 'marketing', html: '<a href="{{unsubscribeUrl}}">x</a>' };
    expect((await t.send({ ...marketing, cc: ['b@example.net'] })).status).toBe(400);
    const { body } = await t.send(marketing);
    const { html, headers } = await storedEmail(body.id);
    const link = (headers as Record<string, string>)['List-Unsubscribe']!.slice(1, -1);
    expect(html).toBe(`<a href="${link}">x</a>`);
    expect(link).not.toContain('example.net');
    const path = new URL(link).pathname;

    expect((await h.call('get', path)).text).toContain('<form method="post">');
    expect((await t.send(marketing)).status).toBe(202);
    expect((await h.call('post', path)).status).toBe(200);
    expect((await h.call('post', path)).status).toBe(200);
    expect((await t.send(marketing)).body.error.code).toBe('recipient_suppressed');
    expect((await t.send()).status).toBe(202);

    const forged = `${path.slice(0, -4)}AAAA`;
    expect((await h.call('post', forged)).status).toBe(404);
  });
});

describe('templates', () => {
  const content = { subject: 'Hi {{name}}', html: '<p>{{name}}</p>' };

  it('are drafted, published and sent in the right language', async () => {
    const created = await t.manage.post('/templates', {
      projectId: t.project.id,
      key: 'welcome',
      name: 'Welcome',
      defaultLocale: 'tr',
    });
    const path = `/templates/${created.body.id}`;
    const template = { key: 'welcome', data: { name: '<b>Ali</b>' } };
    expect((await t.send({ template })).body.error.code).toBe('template_error');
    await t.manage.put(`${path}/drafts/tr`, content);
    await t.manage.put(`${path}/drafts/tr`, { ...content, subject: 'Selam {{name}}' });
    expect((await t.manage.post(`${path}/drafts/tr/publish`)).status).toBe(200);
    expect((await t.manage.post(`${path}/drafts/tr/publish`)).status).toBe(409);

    // An unknown language falls back to the default one.
    const { body } = await t.send({ template: { ...template, locale: 'en' } });
    expect(await storedEmail(body.id)).toMatchObject({
      subject: 'Selam <b>Ali</b>',
      html: '<p>&lt;b&gt;Ali&lt;&#x2F;b&gt;</p>',
    });

    // A new draft does not change what is sent.
    await t.manage.put(`${path}/drafts/tr`, { ...content, subject: 'New' });
    const again = await t.send({ template });
    expect((await storedEmail(again.body.id)).subject).toContain('Selam');
    const { versions } = (await t.manage.get(path)).body as unknown as { versions: object[] };
    expect(versions).toMatchObject([
      { version: 2, status: 'draft' },
      { version: 1, status: 'published' },
    ]);
  });

  it('can start from a built-in one, be copied and tested', async () => {
    const starters = (await t.manage.get('/templates/starters')).body.data;
    expect(starters).toHaveLength(20);
    const created = await t.manage.post('/templates', {
      projectId: t.project.id,
      key: 'otp',
      name: 'OTP',
      starter: starters[0]!.key,
    });
    expect(created.body.versions).toHaveLength(2);
    const copy = await t.manage.post(`/templates/${created.body.id}/duplicate`, {
      key: 'otp-2',
      name: 'Copy',
    });
    expect(copy.body.versions).toHaveLength(2);
    const test = await t.manage.post(`/templates/${copy.body.id}/test-email`, {
      locale: 'tr',
      from: 'noreply@example.com',
      to: 'me@example.net',
    });
    expect(test.status).toBe(202);
  });

  it('are previewed without being stored, and broken ones are explained', async () => {
    const preview = (html: string) =>
      t.manage.post('/templates/preview', { ...content, html, data: { name: 'Ada' } });
    expect((await preview('<p>{{name}}</p>')).body).toMatchObject({
      subject: 'Hi Ada',
      html: '<p>Ada</p>',
      variables: ['name'],
    });
    expect((await preview('{{#a}}')).body.error.code).toBe('template_error');
  });

  it('can be pushed with an API key', async () => {
    const push = (body: object) =>
      t.api('post', '/v1/templates', { key: 'a', ...content, ...body });
    expect((await push({})).status).toBe(400);
    expect((await push({ name: 'A', publish: true })).status).toBe(201);
    expect((await push({ publish: true })).body.versions).toHaveLength(2);
    expect((await t.api('get', '/v1/templates/a')).body.key).toBe('a');
    const other = await h.tenant();
    expect((await other.api('get', '/v1/templates/a')).status).toBe(404);
  });
});

describe('managing emails', () => {
  it('filters, shows and exports them', async () => {
    const first = (await t.send({ to: 'first@example.net', subject: '=1+1' })).body.id;
    await t.send({ to: 'second@example.net', subject: 'Invoice 42' });
    const list = async (query: string) => (await t.manage.get(`/emails?${query}`)).body.data;
    expect(await list('search=invoice')).toHaveLength(1);
    expect(await list('to=first@example.net&status=queued,failed')).toHaveLength(1);
    expect(await list(`until=${new Date(Date.now() - 60_000).toISOString()}`)).toHaveLength(0);
    expect((await list('order=asc'))[0]!.id).toBe(first);
    const page = (await t.manage.get('/emails?order=asc&limit=1')).body;
    expect(await list(`order=asc&cursor=${page.nextCursor}`)).toHaveLength(1);

    const detail = await t.manage.get(`/emails/${first}`);
    expect(detail.body).toMatchObject({ attempts: [], events: [], project: { name: 'P' } });
    expect(detail.text).not.toContain('4711');

    const csv = await t.manage.get('/emails/export');
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.trim().split('\r\n')).toHaveLength(3);
    expect(csv.text).toContain(`"'=1+1"`);
    expect((await h.tenant()).orgId).not.toBe(t.orgId);
  });

  it('quotes cells that a spreadsheet would run', () => {
    expect(csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(csvCell('a"b')).toBe('"a""b"');
  });

  it('retries failed emails, and uncertain ones only on purpose', async () => {
    const { id } = (await t.send()).body;
    const retry = (body: object = {}) => t.manage.post(`/emails/${id}/retry`, body);
    expect((await retry()).status).toBe(409);
    await setStatus(id, 'failed');
    expect((await retry()).body.status).toBe('queued');
    expect(await h.db.withTenant(t.orgId, (tx) => tx.outboxEvent.count())).toBe(2);
    await setStatus(id, 'unknown');
    expect((await retry()).status).toBe(409);
    expect((await retry({ acceptDuplicate: true })).status).toBe(200);
    await setStatus(id, 'unknown');
    const resolve = () => t.manage.post(`/emails/${id}/resolve`, { status: 'accepted' });
    expect((await resolve()).body.status).toBe('accepted');
    expect((await resolve()).status).toBe(409);
  });

  it('needs permission', async () => {
    const { id } = (await t.send()).body;
    const { token } = await h.createUser({ orgId: t.orgId, role: 'viewer' });
    const call = (method: 'get' | 'post', url: string) => h.call(method, t.path + url, { token });
    expect((await call('get', '/emails')).status).toBe(200);
    expect((await call('post', `/emails/${id}/cancel`)).status).toBe(403);
    const stranger = await h.createUser({ orgId: (await h.createOrganization()).id });
    const foreign = { token: stranger.token };
    expect((await h.call('get', `${t.path}/emails/${id}`, foreign)).status).toBe(404);
  });
});

import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { quotaKey, quotaWindow } from '@bitig/shared';
import { checkRecord, checkSpf, fullName, mergeSpf } from '../src/domains/dns-check.js';
import { DnsResolver } from '../src/infra/dns-resolver.js';
import { REDIS } from '../src/infra/infra.module.js';
import { rates } from '../src/stats/stats.service.js';
import { Harness, PASSWORD, type Body } from './harness.js';

let h: Harness;
let t: Awaited<ReturnType<Harness['tenant']>>;
beforeAll(async () => {
  h = await Harness.start({ METRICS_TOKEN: 'metrics-token-metrics' });
});
afterAll(() => h.stop());
beforeEach(async () => {
  t = await h.tenant();
});

const usageOf = ({ body }: { body: Body }) =>
  Object.fromEntries((body.usage as { period: string }[]).map((item) => [item.period, item]));

describe('provider limits', () => {
  it('are editable, and usage can be corrected', async () => {
    const path = `/providers/${t.provider.id}`;
    const quota = { dailyLimit: 300, freeDailyLimit: 200, costPerThousand: 1.25 };
    const set = await t.manage.put(`${path}/quota`, quota);
    expect(set.body.quota).toMatchObject({ ...quota, hourlyLimit: null });
    expect(usageOf(set).day).toMatchObject({ used: 0, limit: 300, freeLimit: 200 });

    const redis = h.app.get<Redis>(REDIS);
    const key = quotaKey(t.provider.id, 'day', quotaWindow('day', new Date()).start);
    await redis.set(key, 999);
    const correct = (used: number) => t.manage.post(`${path}/usage`, { period: 'day', used });
    expect(usageOf(await correct(120)).day).toMatchObject({ used: 120 });
    expect(await redis.exists(key)).toBe(0);
    expect(usageOf(await correct(7)).day).toMatchObject({ used: 7 });
    const invalid = { resetTimezone: 'Mars/Base' };
    expect((await t.manage.put(`${path}/quota`, invalid)).status).toBe(400);
  });

  it('come with a list of provider types and their fields', async () => {
    const { data } = (await t.manage.get('/providers/types')).body;
    expect(data.map(({ type }) => type)).toContain('amazon_ses');
    const ses = data.find(({ type }) => type === 'amazon_ses')!;
    expect(ses.credentials).toMatchObject({ required: ['accessKeyId', 'secretAccessKey'] });
  });

  it('let a paused provider be used again', async () => {
    const openedUntil = new Date(Date.now() + 60_000);
    await h.db.withTenant(t.orgId, (tx) =>
      tx.providerHealth.updateMany({ data: { circuitState: 'open', openedUntil } }),
    );
    expect((await t.manage.get('/overview')).body.alerts).toMatchObject([
      { type: 'provider_paused' },
      { type: 'no_worker' },
    ]);
    const { body } = await t.manage.post(`/providers/${t.provider.id}/reset-circuit`);
    expect(body.health).toMatchObject({ circuitState: 'closed' });
  });
});

describe('routing rules', () => {
  it('are unique per scope and only use known providers', async () => {
    const rule = {
      strategy: 'weighted_round_robin',
      providers: [{ id: t.provider.id, weight: 3 }],
    };
    const created = await t.manage.post('/routing-rules', { ...rule, projectId: t.project.id });
    expect(created.body).toMatchObject({ enabled: true, providers: [{ weight: 3 }] });
    const again = await t.manage.post('/routing-rules', { ...rule, projectId: t.project.id });
    expect(again.status).toBe(409);
    const foreign = { ...rule, providers: [{ id: (await h.tenant()).provider.id }] };
    expect((await t.manage.post('/routing-rules', foreign)).status).toBe(404);
    const path = `/routing-rules/${created.body.id}`;
    expect((await t.manage.put(path, { strategy: 'cost', providers: [] })).body).toMatchObject({
      strategy: 'cost',
      project: null,
      providers: [],
    });
    expect((await t.manage.delete(path)).status).toBe(204);
  });

  it('keep the default provider inside the project', async () => {
    const path = `/projects/${t.project.id}`;
    const set = (defaultProviderId: string | null) => t.manage.patch(path, { defaultProviderId });
    expect((await set(t.provider.id)).body.defaultProviderId).toBe(t.provider.id);
    expect((await set((await h.tenant()).provider.id)).status).toBe(400);
    await t.put(`${path}/providers`, []);
    expect((await t.manage.get(path)).body.defaultProviderId).toBeNull();
  });
});

describe('provider webhooks', () => {
  async function resend() {
    const { id } = await t.post('/providers', {
      name: 'R',
      type: 'resend',
      credentials: { apiKey: 're_12345678' },
    });
    const secret = Buffer.from('a very secret value').toString('base64');
    const set = await t.manage.post(`/providers/${id}/webhook-secret`, {
      secret: `whsec_${secret}`,
    });
    expect(set.body).toEqual({ secret: null });
    return { id, secret };
  }

  it('are stored when their signature is right', async () => {
    const { id, secret } = await resend();
    const body = JSON.stringify({
      type: 'email.delivered',
      created_at: '2026-01-01T00:00:00Z',
      data: { email_id: 'p-1', to: ['a@example.net'] },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', Buffer.from(secret, 'base64'))
      .update(`m1.${timestamp}.${body}`)
      .digest('base64');
    const receive = (text: string) =>
      h.raw(`/webhooks/providers/${id}`, text, {
        'content-type': 'application/json',
        'svix-id': 'm1',
        'svix-timestamp': timestamp,
        'svix-signature': `v1,${signature}`,
      });
    expect((await receive(`${body} `)).status).toBe(401);
    expect((await receive(body)).body).toEqual({ received: 1 });
    const events = await h.db.withTenant(t.orgId, (tx) =>
      tx.outboxEvent.findMany({ where: { type: 'provider.event' } }),
    );
    expect(events).toMatchObject([
      { aggregateId: id, payload: { type: 'delivered', providerMessageId: 'p-1' } },
    ]);
  });

  it('get a secret from Bitig where the provider has none', async () => {
    const { id } = await t.post('/providers', {
      name: 'B',
      type: 'brevo',
      credentials: { apiKey: 'xkeysib-12345678' },
    });
    const { secret } = (await t.manage.post(`/providers/${id}/webhook-secret`, {})).body;
    const receive = (token: string, text: string) =>
      h.raw(`/webhooks/providers/${id}`, text, { authorization: `Bearer ${token}` });
    expect((await receive('wrong', '{}')).status).toBe(401);
    expect((await receive(secret as string, 'not json')).status).toBe(400);
    expect((await receive(secret as string, '{"event":"unsubscribed"}')).status).toBe(200);
  });

  it('are unknown for providers without a secret', async () => {
    expect((await h.raw(`/webhooks/providers/${t.provider.id}`, '{}')).status).toBe(404);
    expect((await h.raw(`/webhooks/providers/${randomUUID()}`, '{}')).status).toBe(404);
  });
});

describe('project webhooks', () => {
  it('show their secret once and queue test events', async () => {
    const body = {
      projectId: t.project.id,
      url: 'https://example.com/hook',
      events: ['email.delivered'],
    };
    const created = await t.manage.post('/webhooks', body);
    expect(created.body.secret).toMatch(/^whsec_/);
    const path = `/webhooks/${created.body.id}`;
    expect((await t.manage.get('/webhooks')).text).not.toContain('whsec_');
    const rotated = await t.manage.post(`${path}/rotate-secret`);
    expect(rotated.body.secret).not.toBe(created.body.secret);
    expect((await t.manage.post(`${path}/test`)).status).toBe(202);
    const { data } = (await t.manage.get(`${path}/deliveries`)).body;
    expect(data).toMatchObject([{ status: 'pending', payload: { type: 'webhook.test' } }]);
    expect((await t.manage.post(`${path}/deliveries/${data[0]!.id}/redeliver`)).status).toBe(404);
    for (const url of ['ftp://example.com', 'https://a:b@example.com', 'x']) {
      expect((await t.manage.patch(path, { url })).status, url).toBe(400);
    }
    expect((await t.manage.delete(path)).status).toBe(204);
  });
});

describe('domain check', () => {
  const zone: Record<string, string[]> = {
    'example.com': ['v=spf1 include:_spf.a.com ~all', 'other'],
    '_spf.a.com': ['v=spf1 ip4:192.0.2.1 a mx -all'],
    'loop.com': ['v=spf1 include:loop.com -all'],
    'two.com': ['v=spf1 -all', 'v=spf1 +all'],
    's1._domainkey.example.com': ['v=DKIM1; k=rsa; p=abc'],
    's2._domainkey.example.com': ['v=DKIM1; p='],
    '_dmarc.example.com': ['v=DMARC1; p=reject; sp=none'],
  };
  const dns = {
    txt: (name: string) => Promise.resolve(zone[name] ?? []),
    mx: () => Promise.resolve([{ priority: 10, exchange: 'mx.a.com' }]),
    cname: () => Promise.resolve(['target.a.com']),
  } as unknown as DnsResolver;

  it('counts SPF lookups and finds mistakes', async () => {
    expect(await checkSpf(dns, 'example.com')).toMatchObject({ status: 'ok', lookups: 3 });
    expect((await checkSpf(dns, 'loop.com')).problems).toEqual(['too_many_lookups']);
    expect((await checkSpf(dns, 'two.com')).problems).toEqual([
      'multiple_records',
      'allows_everyone',
    ]);
    expect((await checkSpf(dns, 'none.com')).status).toBe('missing');
  });

  it('extends an SPF record instead of adding a second one', async () => {
    expect(mergeSpf('v=spf1 include:a.com ~all', 'v=spf1 include:b.com -all')).toBe(
      'v=spf1 include:a.com include:b.com ~all',
    );
    const check = (value: string) =>
      checkRecord(dns, 'example.com', { type: 'TXT', name: '@', value });
    expect(await check('v=spf1 include:b.com ~all')).toMatchObject({
      found: false,
      mergedValue: 'v=spf1 include:_spf.a.com include:b.com ~all',
    });
    expect(await check('"v=spf1 include:_spf.a.com ~all"')).toMatchObject({ found: true });
  });

  it('understands relative names', () => {
    expect(fullName('@', 'a.com')).toBe('a.com');
    expect(fullName('send', 'a.com')).toBe('send.a.com');
    expect(fullName('send.mail', 'mail.a.com')).toBe('send.mail.a.com');
    expect(fullName('k._domainkey.a.com.', 'a.com')).toBe('k._domainkey.a.com');
  });

  it('is stored with the domain', async () => {
    const resolver = h.app.get(DnsResolver);
    const mocks = [
      vi.spyOn(resolver, 'txt').mockImplementation((name) => dns.txt(name)),
      vi.spyOn(resolver, 'mx').mockImplementation((name) => dns.mx(name)),
    ];
    const path = `/domains/${t.domain.id}`;
    await t.manage.patch(path, { dkimSelectors: ['s1', 's2', 's3'] });
    expect((await t.manage.post(`${path}/check`)).body.dnsStatus).toMatchObject({
      dkim: [{ status: 'ok' }, { status: 'revoked' }, { status: 'missing' }],
      dmarc: { status: 'ok', policy: 'reject' },
      mx: { status: 'ok' },
    });
    expect((await t.manage.get(path)).body.dnsCheckedAt).not.toBeNull();
    mocks.forEach((mock) => mock.mockRestore());
  });
});

describe('statistics', () => {
  it('count per day, project and status', async () => {
    const { id } = (await t.send()).body;
    await t.send();
    await h.db.withTenant(t.orgId, async (tx) => {
      await tx.email.update({ where: { id }, data: { status: 'bounced' } });
      await tx.emailAttempt.create({
        data: {
          organizationId: t.orgId,
          emailId: id,
          providerId: t.provider.id,
          number: 1,
          status: 'accepted',
        },
      });
    });
    const { body } = await t.manage.get('/stats?days=7&timezone=Europe/Istanbul');
    expect(body).toMatchObject({
      total: 2,
      totals: { bounced: 1, queued: 1 },
      rates: { delivery: 0, bounce: 1, success: 1 },
      byProject: [{ name: 'P', total: 2, failed: 1 }],
      byProvider: [{ name: 'Fake', accepted: 1 }],
      failures: [{ reason: 'bounced', count: 1 }],
    });
    const series = body.series as { day: string; total: number }[];
    expect(series).toHaveLength(7);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' });
    expect(series.at(-1)).toMatchObject({ day: today.format(new Date()), total: 2 });

    expect((await t.api('get', '/v1/statistics?days=1')).body.total).toBe(2);
    expect((await t.manage.get('/overview')).body.emails).toMatchObject({ total: 2, today: 2 });
    expect((await t.manage.get('/queues')).body).toMatchObject({ waiting: 1, workers: 0 });
    const other = await h.tenant();
    expect((await other.manage.get('/stats')).body.total).toBe(0);
    expect((await other.manage.get(`/stats?projectId=${t.project.id}`)).body.total).toBe(0);
  });

  it('say nothing when nothing is known', () => {
    expect(rates({ queued: 3 })).toEqual({
      delivery: null,
      bounce: null,
      complaint: null,
      success: null,
    });
  });

  it('are readable for applications together with their senders', async () => {
    expect((await t.api('get', '/v1/senders')).body.data).toEqual([
      { email: 'noreply@example.com', displayName: 'Bitig', canSend: true },
    ]);
    expect((await t.api('get', '/v1/domains')).body.data).toMatchObject([{ name: 'example.com' }]);
  });
});

describe('system emails', () => {
  const lastEmail = () =>
    h.db.withTenant(t.orgId, (tx) => tx.email.findFirst({ orderBy: { id: 'desc' } }));
  const configure = async () => {
    const { token } = await h.createUser({ superAdmin: true });
    const body = { projectId: t.project.id, from: 'noreply@example.com', locale: 'en' };
    const set = (value: object) =>
      h.call('put', '/manage/v1/system/email', { token, body: { ...body, ...value } });
    expect((await set({ from: 'x@evil.com' })).status).toBe(403);
    expect((await set({})).status).toBe(200);
  };

  it('are configured by platform administrators only', async () => {
    const response = await h.call('get', '/manage/v1/system/email', { token: t.token });
    expect(response.status).toBe(403);
  });

  it('bring an invitation', async () => {
    await configure();
    const { body } = await t.manage.post('/invitations', { email: 'new@x.net', role: 'viewer' });
    // Only the invited person gets the link.
    expect(body).toMatchObject({ emailSent: true, token: null, url: null });
    const email = await lastEmail();
    expect(email).toMatchObject({ to: ['new@x.net'], priority: 'high' });
    expect(email!.text).toMatch(/\/accept-invitation#[\w-]+/);
  });

  it('cannot be redirected by the organization that sends them', async () => {
    await configure();
    const admin = await h.createUser({ superAdmin: true });
    const other = await h.tenant();
    const changes = [
      [`/projects/${t.project.id}/providers`, { ids: [t.provider.id] }],
      [`/domains/${t.domain.id}/providers`, { ids: [t.provider.id] }],
    ] as const;
    for (const [url, body] of changes) {
      expect((await t.manage.put(url, body)).status).toBe(403);
      const allowed = await h.call('put', t.path + url, { token: admin.token, body });
      expect(allowed.status).toBeLessThan(300);
    }
    const provider = { name: 'Mine', type: 'fake' };
    expect((await t.manage.post('/providers', provider)).status).toBe(403);
    expect((await t.manage.get('/providers')).status).toBe(200);
    expect((await other.manage.post('/providers', provider)).status).toBe(201);
  });

  it('let a user choose a new password once', async () => {
    await configure();
    const user = await h.createUser({ orgId: t.orgId });
    const forgot = (email: string) =>
      h.call('post', '/manage/v1/auth/forgot-password', { body: { email } });
    expect((await forgot('nobody@example.test')).status).toBe(204);
    expect((await forgot(user.email)).status).toBe(204);
    await expect.poll(async () => (await lastEmail())?.to).toEqual([user.email]);
    const token = /#([\w-]+)/.exec((await lastEmail())!.text!)![1]!;
    const reset = () =>
      h.call('post', '/manage/v1/auth/reset-password', {
        body: { token, password: 'a brand new password' },
      });
    expect((await reset()).status).toBe(204);
    expect((await reset()).status).toBe(404);
    expect((await h.login(user.email, PASSWORD)).status).toBe(401);
    expect((await h.login(user.email, 'a brand new password')).status).toBe(200);
    expect((await h.call('get', '/manage/v1/auth/me', { token: user.token })).status).toBe(401);
  });
});

it('shows metrics only with their token', async () => {
  expect((await h.call('get', '/metrics')).status).toBe(401);
  const { text } = await h.call('get', '/metrics', { token: 'metrics-token-metrics' });
  expect(text).toContain('route="/manage/v1/orgs/:orgId/providers"');
  expect(text).not.toContain(t.orgId);
});

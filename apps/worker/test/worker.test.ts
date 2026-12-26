import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createDatabase,
  type Email,
  type Prisma,
  type ProviderType,
  type RoutingStrategy,
  type Tx,
} from '@postrota/database';
import {
  ProviderError,
  type EmailMessage,
  type ErrorCategory,
  type ProviderEvent,
} from '@postrota/email-providers';
import {
  attachmentContext,
  generateWebhookSecret,
  Keyring,
  sealContent,
  signWebhook,
  webhookContext,
} from '@postrota/shared';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { readMailboxes } from '../src/mailboxes.js';
import { purgeExpired, recoverAbandoned, requeueOverdue } from '../src/maintenance.js';
import { EmailProcessor, retryDelaySeconds } from '../src/processor.js';
import { nextStatus, processProviderEvents } from '../src/provider-events.js';
import { EmailQueues } from '../src/queues.js';
import { QuotaService } from '../src/quota.js';
import { deliverWebhooks } from '../src/webhooks.js';
import { startWorker } from '../src/worker.js';
import { TEST_ENV } from './env.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: TEST_ENV.databaseUrl,
  REDIS_URL: TEST_ENV.redisUrl,
  ENCRYPTION_KEYS: `1:${'0'.repeat(64)}`,
  RETRY_BASE_SECONDS: '0.02',
  MAX_ATTEMPTS: '4',
  ALLOW_PRIVATE_NETWORK: 'true',
  ALLOW_PRIVATE_WEBHOOKS: 'true',
});
const logger = pino({ level: 'silent' });
const db = createDatabase(TEST_ENV.databaseUrl);
const redis = new Redis(TEST_ENV.redisUrl);
const quotaService = new QuotaService(redis);
const keyring = new Keyring(config.ENCRYPTION_KEYS);
afterAll(async () => {
  await db.client.$disconnect();
  await redis.quit();
});

type Behaviour = ErrorCategory | 'accept' | 'hang';
/** What each provider does, one entry per call. The last entry repeats. */
let script: Map<string, Behaviour[]>;
let sent: { providerId: string; message: EmailMessage }[];
beforeEach(() => {
  script = new Map();
  sent = [];
});

const open = ({ id }: { id: string }) => ({
  verifyConnection: () => Promise.resolve('ok' as const),
  async send(message: EmailMessage) {
    sent.push({ providerId: id, message });
    const steps = script.get(id) ?? ['accept'];
    const step = steps.length > 1 ? steps.shift()! : steps[0]!;
    if (step === 'hang') return new Promise<never>(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 2));
    if (step !== 'accept') throw new ProviderError(step, `simulated ${step}`);
    return { providerMessageId: randomUUID(), rejectedRecipients: [] };
  },
});
const processor = new EmailProcessor(db, open, quotaService, keyring, config, logger);

async function tenant(types: ProviderType[] = ['fake'], bodyRetentionDays?: number) {
  return db.withSystem(async (tx) => {
    const { id: organizationId } = await tx.organization.create({ data: { name: 'Org' } });
    const project = await tx.project.create({
      data: { organizationId, name: 'P', bodyRetentionDays: bodyRetentionDays ?? null },
    });
    const domain = await tx.domain.create({
      data: {
        organizationId,
        name: 'example.com',
        verificationToken: 't',
        verifiedAt: new Date(),
      },
    });
    await tx.sender.create({
      data: {
        organizationId,
        domainId: domain.id,
        email: 'noreply@example.com',
        projects: { create: { organizationId, projectId: project.id } },
      },
    });
    const providers: string[] = [];
    for (const [index, type] of types.entries()) {
      const { id: providerId } = await tx.provider.create({
        data: {
          organizationId,
          name: `p${index}`,
          type,
          priority: index,
          health: { create: { organizationId } },
        },
      });
      await tx.projectProvider.create({
        data: { organizationId, projectId: project.id, providerId },
      });
      await tx.domainProviderVerification.create({
        data: { organizationId, domainId: domain.id, providerId, status: 'verified' },
      });
      providers.push(providerId);
    }
    return { organizationId, projectId: project.id, providers };
  });
}
type Tenant = Awaited<ReturnType<typeof tenant>>;

const createEmail = ({ organizationId, projectId }: Tenant, data: Partial<Email> = {}) =>
  db.withTenant(organizationId, async (tx) => {
    const messageId = `${randomUUID()}@example.com`;
    const content = { html: '<p>x</p>', text: 'secret 123456', headers: {} };
    const email = await tx.email.create({
      data: {
        organizationId,
        projectId,
        messageId,
        ...sealContent(keyring, messageId, content),
        fromEmail: 'noreply@example.com',
        to: ['someone@example.net'],
        subject: 'Hi',
        ...(data as object),
      },
    });
    await tx.outboxEvent.create({
      data: {
        organizationId,
        type: 'email.process',
        aggregateId: email.id,
        payload: { priority: email.priority, dueAt: email.nextActionAt?.getTime() ?? 0 },
      },
    });
    return email;
  });

const read = ({ organizationId }: Tenant, id: string) =>
  db.withTenant(organizationId, (tx) =>
    tx.email.findUniqueOrThrow({
      where: { id },
      include: { attempts: { orderBy: { number: 'asc' } }, events: true },
    }),
  );
const run = (t: Tenant, id: string) => processor.process(t.organizationId, id);
const makeDue = (t: Tenant, id: string) =>
  db.withTenant(t.organizationId, (tx) =>
    tx.email.update({ where: { id }, data: { nextActionAt: new Date(Date.now() - 1000) } }),
  );

/** Runs due attempts without the queue until the email rests. */
async function settle(t: Tenant, id: string) {
  for (let i = 0; i < 20; i++) {
    const { status } = await read(t, id);
    if (status !== 'queued' && status !== 'deferred') break;
    await makeDue(t, id);
    await run(t, id);
  }
  return read(t, id);
}

describe('one attempt', () => {
  it('sends the stored message and records the result', async () => {
    const t = await tenant();
    const email = await createEmail(t, { fromName: 'Postrota' });
    await run(t, email.id);
    const result = await read(t, email.id);
    expect(result).toMatchObject({ status: 'accepted', attemptCount: 1, nextActionAt: null });
    expect(result.acceptedAt).not.toBeNull();
    expect(result.deliveredAt).toBeNull();
    expect(result.attempts).toMatchObject([{ status: 'accepted', providerId: t.providers[0] }]);
    expect(result.events.map(({ type }) => type)).toEqual(['accepted']);
    expect(sent[0]!.message).toMatchObject({
      messageId: email.messageId,
      from: { email: 'noreply@example.com', name: 'Postrota' },
      html: '<p>x</p>',
    });
  });

  it('opens encrypted attachments, and waits while the key is missing', async () => {
    const t = await tenant();
    const email = await createEmail(t);
    const file = { filename: 'a.txt', contentType: 'text/plain', size: 5 };
    const sealed = keyring.encryptBytes(Buffer.from('hello'), attachmentContext(email.messageId));
    await db.withTenant(t.organizationId, (tx) =>
      tx.emailAttachment.create({
        data: {
          ...file,
          organizationId: t.organizationId,
          emailId: email.id,
          keyVersion: sealed.keyVersion,
          content: sealed.ciphertext,
        },
      }),
    );
    const other = new Keyring(`2:${'1'.repeat(64)}`);
    const locked = new EmailProcessor(db, open, quotaService, other, config, logger);
    await expect(locked.process(t.organizationId, email.id)).rejects.toThrow('version 1');
    expect(await read(t, email.id)).toMatchObject({ status: 'queued', attempts: [] });
    await run(t, email.id);
    expect(sent[0]!.message.attachments).toMatchObject([
      { filename: 'a.txt', content: Buffer.from('hello') },
    ]);
  });

  it('is made once however many workers get the job', async () => {
    const t = await tenant();
    const { id } = await createEmail(t);
    await Promise.all(Array.from({ length: 20 }, () => run(t, id)));
    await run(t, id);
    expect(sent).toHaveLength(1);
    expect((await read(t, id)).attempts).toHaveLength(1);
  });

  it('is not made for a cancelled email', async () => {
    const t = await tenant();
    const { id } = await createEmail(t, { status: 'cancelled' });
    await run(t, id);
    expect(sent).toHaveLength(0);
  });

  it('fails clearly when no provider may send', async () => {
    const t = await tenant();
    const { id } = await createEmail(t, { fromEmail: 'a@other.com' });
    await run(t, id);
    expect(await read(t, id)).toMatchObject({ status: 'failed', attemptCount: 0 });
    expect(sent).toHaveLength(0);
  });
});

describe('failures', () => {
  it.each<[ErrorCategory, string]>([
    ['invalid_recipient', 'rejected'],
    ['permanent', 'failed'],
    ['unknown_outcome', 'unknown'],
  ])('%s ends as %s without trying another provider', async (category, status) => {
    const t = await tenant(['fake', 'fake']);
    script.set(t.providers[0]!, [category]);
    const { id } = await createEmail(t);
    expect((await settle(t, id)).status).toBe(status);
    expect(sent).toHaveLength(1);
  });

  it.each<ErrorCategory>([
    'temporary',
    'rate_limit',
    'quota_exceeded',
    'authentication',
    'domain_verification',
    'network_timeout',
    'provider_unavailable',
  ])('%s moves on to the next provider at once', async (category) => {
    const t = await tenant(['fake', 'fake']);
    script.set(t.providers[0]!, [category]);
    const { id } = await createEmail(t);
    await run(t, id);
    const waiting = await read(t, id);
    expect(waiting.status).toBe('deferred');
    expect(waiting.nextActionAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await settle(t, id)).status).toBe('accepted');
    expect(sent.map(({ providerId }) => providerId)).toEqual(t.providers);
  });

  it('gives up after the configured number of attempts', async () => {
    const t = await tenant();
    script.set(t.providers[0]!, ['temporary']);
    const { id } = await createEmail(t);
    expect(await settle(t, id)).toMatchObject({ status: 'failed', attemptCount: 4 });
    expect(sent).toHaveLength(4);
  });

  it('waits longer each time, with jitter and an upper limit', () => {
    const slow = { ...config, RETRY_BASE_SECONDS: 30, RETRY_MAX_SECONDS: 3600 };
    expect([1, 2, 3].map((n) => retryDelaySeconds(n, slow, 1))).toEqual([30, 60, 120]);
    expect(retryDelaySeconds(1, slow, 0)).toBe(15);
    expect(retryDelaySeconds(20, slow, 1)).toBe(3600);
  });
});

describe('uncertain outcomes', () => {
  it('are repeated only at the same provider when it is idempotent', async () => {
    const t = await tenant(['resend', 'fake']);
    script.set(t.providers[0]!, ['unknown_outcome', 'accept']);
    const { id } = await createEmail(t);
    expect((await settle(t, id)).status).toBe('accepted');
    expect(sent.map(({ providerId }) => providerId)).toEqual([t.providers[0], t.providers[0]]);
    expect(new Set(sent.map(({ message }) => message.idempotencyKey)).size).toBe(1);
  });

  it('stay unknown when later answers are refusals', async () => {
    const t = await tenant(['resend', 'fake']);
    script.set(t.providers[0]!, ['unknown_outcome', 'domain_verification']);
    const { id } = await createEmail(t);
    expect((await settle(t, id)).status).toBe('unknown');
    expect(sent.every(({ providerId }) => providerId === t.providers[0])).toBe(true);
  });
});

describe('a worker that dies while sending', () => {
  async function abandon(t: Tenant) {
    script.set(t.providers[0]!, ['hang', 'accept']);
    const { id } = await createEmail(t);
    void run(t, id);
    await expect.poll(() => sent.length).toBe(1);
    await run(t, id);
    expect(sent).toHaveLength(1);
    await recoverAbandoned(db, config, logger);
    expect((await read(t, id)).status).toBe('processing');
    await makeDue(t, id);
    await Promise.all([1, 2, 3].map(() => recoverAbandoned(db, config, logger)));
    return id;
  }

  it('leaves the email unknown and does not send it again', async () => {
    const t = await tenant(['fake', 'fake']);
    const id = await abandon(t);
    const result = await settle(t, id);
    expect(result.status).toBe('unknown');
    expect(result.attempts).toMatchObject([{ status: 'unknown', errorCode: 'worker_lost' }]);
    expect(sent).toHaveLength(1);
  });

  it('lets an idempotent provider repeat the request', async () => {
    const t = await tenant(['resend']);
    const id = await abandon(t);
    expect((await settle(t, id)).status).toBe('accepted');
    expect(sent).toHaveLength(2);
  });
});

it('accepts an answer that arrives after the email was given up', async () => {
  const t = await tenant();
  let answer!: () => void;
  const slow = new EmailProcessor(
    db,
    () => ({
      verifyConnection: () => Promise.resolve('ok'),
      send: () =>
        new Promise((resolve) => {
          answer = () => resolve({ providerMessageId: 'late', rejectedRecipients: [] });
        }),
    }),
    quotaService,
    keyring,
    config,
    logger,
  );
  const { id } = await createEmail(t);
  const running = slow.process(t.organizationId, id);
  await expect.poll(() => answer).toBeDefined();
  await makeDue(t, id);
  await recoverAbandoned(db, config, logger);
  expect((await read(t, id)).status).toBe('unknown');
  answer();
  await running;
  expect((await read(t, id)).status).toBe('accepted');
});

it('holds the emails of a paused project and drops those that may no longer be sent', async () => {
  const t = await tenant();
  const change = (update: (tx: Tx) => Promise<unknown>) => db.withTenant(t.organizationId, update);
  const setStatus = (status: 'paused' | 'active' | 'archived') =>
    change((tx) => tx.project.update({ where: { id: t.projectId }, data: { status } }));
  const { id } = await createEmail(t);
  await setStatus('paused');
  await run(t, id);
  expect(await read(t, id)).toMatchObject({ status: 'deferred', attempts: [] });
  await setStatus('active');
  await makeDue(t, id);
  await run(t, id);
  expect((await read(t, id)).status).toBe('accepted');

  const stopped = [await createEmail(t), await createEmail(t), await createEmail(t)];
  await change((tx) => tx.sender.updateMany({ data: { enabled: false } }));
  await run(t, stopped[0]!.id);
  await change((tx) => tx.sender.updateMany({ data: { enabled: true } }));
  await setStatus('archived');
  await run(t, stopped[1]!.id);
  await setStatus('active');
  await change((tx) => tx.projectSender.deleteMany());
  await run(t, stopped[2]!.id);
  for (const email of stopped) {
    expect(await read(t, email.id)).toMatchObject({ status: 'failed', attempts: [] });
  }
  expect(sent).toHaveLength(1);
});

it('removes bodies after the retention period but keeps waiting emails intact', async () => {
  const now = await tenant(['fake'], 0);
  const later = await tenant(['fake'], 5);
  const [done, waiting, kept] = [
    await createEmail(now),
    await createEmail(now),
    await createEmail(later),
  ];
  await run(now, done.id);
  await run(later, kept.id);
  await purgeExpired(db, config);
  expect((await read(now, done.id)).contentCiphertext).toBeNull();
  expect((await read(now, waiting.id)).contentCiphertext).not.toBeNull();
  expect((await read(later, kept.id)).contentCiphertext).not.toBeNull();
});

describe('the running worker', () => {
  it('delivers a mixed load exactly once and survives a lost queue and restarts', async () => {
    const t = await tenant(['fake', 'fake']);
    script.set(t.providers[0]!, [...Array<Behaviour>(10).fill('temporary'), 'accept']);
    const ids: string[] = [];
    for (let i = 0; i < 60; i++) {
      const priority = (['high', 'normal', 'bulk'] as const)[i % 3]!;
      ids.push((await createEmail(t, { priority })).id);
    }
    // Two emails whose events reached Redis, which then lost its data.
    const lost = [ids[0]!, ids[1]!];
    await db.withTenant(t.organizationId, async (tx) => {
      await tx.outboxEvent.deleteMany({ where: { aggregateId: { in: lost } } });
      await tx.email.updateMany({
        where: { id: { in: lost } },
        data: { nextActionAt: new Date(Date.now() - 120_000) },
      });
    });

    let workers = [1, 2].map(() => startWorker(config, db, open, keyring, logger));
    await expect.poll(() => sent.length, { timeout: 10_000 }).toBeGreaterThan(5);
    await Promise.all(workers.map((worker) => worker.stop()));
    workers = [1, 2].map(() => startWorker(config, db, open, keyring, logger));
    const count = () =>
      db.withTenant(t.organizationId, (tx) =>
        tx.email.count({ where: { id: { in: ids }, status: 'accepted' } }),
      );
    await expect.poll(count, { timeout: 15_000 }).toBe(60);
    expect(await workers[0]!.isReady()).toBe(true);
    await Promise.all(workers.map((worker) => worker.stop()));

    const accepted = await db.withTenant(t.organizationId, (tx) =>
      tx.emailAttempt.groupBy({
        by: ['emailId'],
        where: { status: 'accepted' },
        _count: true,
      }),
    );
    expect(accepted).toHaveLength(60);
    expect(accepted.every(({ _count }) => _count === 1)).toBe(true);
    // Leftovers of earlier tests are sent too, so only this tenant's calls count.
    const calls = sent.filter(({ providerId }) => t.providers.includes(providerId));
    const perEmail = Map.groupBy(calls, ({ message }) => message.idempotencyKey);
    expect(perEmail.size).toBe(60);
    expect(calls).toHaveLength(70);
    const others = sent.filter((call) => !calls.includes(call));
    expect(others.every(({ message }) => !ids.includes(message.idempotencyKey))).toBe(true);
  });

  it('does not queue the same attempt twice', async () => {
    const t = await tenant();
    const { id } = await createEmail(t, { nextActionAt: new Date(Date.now() - 120_000) });
    const queues = new EmailQueues(TEST_ENV.redisUrl);
    await expect.poll(() => queues.ping().catch(() => null)).toBe('PONG');
    await requeueOverdue(db, queues);
    await requeueOverdue(db, queues);
    const waiting = await redis.lrange('bull:postrota-email-normal:wait', 0, -1);
    expect(waiting.filter((job) => job.startsWith(id))).toHaveLength(1);
    await queues.close();
  });
});

const setQuota = (
  t: Tenant,
  index: number,
  data: Partial<Prisma.ProviderQuotaUncheckedCreateInput>,
) =>
  db.withTenant(t.organizationId, (tx) =>
    tx.providerQuota.create({
      data: { providerId: t.providers[index]!, organizationId: t.organizationId, ...data },
    }),
  );
const setProject = (t: Tenant, data: Prisma.ProjectUncheckedUpdateInput) =>
  db.withTenant(t.organizationId, (tx) => tx.project.update({ where: { id: t.projectId }, data }));
const usage = (t: Tenant, index = 0) =>
  db.withTenant(t.organizationId, async (tx) => {
    const rows = await tx.providerUsage.findMany({ where: { providerId: t.providers[index]! } });
    return Object.fromEntries(rows.map(({ period, used }) => [period, used]));
  });
const health = (t: Tenant, index = 0) =>
  db.withTenant(t.organizationId, (tx) =>
    tx.providerHealth.findUniqueOrThrow({ where: { providerId: t.providers[index]! } }),
  );
const callsPer = (t: Tenant) =>
  t.providers.map((id) => sent.filter(({ providerId }) => providerId === id).length);
async function sendMany(t: Tenant, count: number, data: Partial<Email> = {}) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) ids.push((await createEmail(t, data)).id);
  return ids;
}

describe('quota', () => {
  it('sends exactly 100 emails with a limit of 100 and 20 parallel workers', async () => {
    const t = await tenant();
    await setQuota(t, 0, { dailyLimit: 100 });
    const ids = await sendMany(t, 130);
    const processors = Array.from(
      { length: 20 },
      () => new EmailProcessor(db, open, quotaService, keyring, config, logger),
    );
    const waiting = [...ids];
    await Promise.all(
      processors.map(async (worker) => {
        for (let id = waiting.pop(); id; id = waiting.pop()) {
          await worker.process(t.organizationId, id);
        }
      }),
    );
    expect(sent).toHaveLength(100);
    expect(await usage(t)).toMatchObject({ day: 100, month: 100 });
    const deferred = await db.withTenant(t.organizationId, (tx) =>
      tx.email.findMany({ where: { status: 'deferred' } }),
    );
    expect(deferred).toHaveLength(30);
    expect(deferred.every(({ nextActionAt }) => nextActionAt! > new Date())).toBe(true);
    expect(deferred.every(({ attemptCount }) => attemptCount === 0)).toBe(true);
  });

  it('survives the loss of Redis, because the database has the count', async () => {
    const t = await tenant();
    await setQuota(t, 0, { dailyLimit: 2 });
    const ids = await sendMany(t, 3);
    await run(t, ids[0]!);
    await run(t, ids[1]!);
    await redis.del(...(await redis.keys(`postrota:quota:${t.providers[0]}:*`)));
    await run(t, ids[2]!);
    expect(sent).toHaveLength(2);
  });

  it('counts recipients and moves on when they do not fit', async () => {
    const t = await tenant(['fake', 'fake']);
    await setQuota(t, 0, { dailyLimit: 3 });
    const to = ['a@x.net', 'b@x.net'];
    for (const id of await sendMany(t, 2, { to })) await run(t, id);
    expect(callsPer(t)).toEqual([1, 1]);
    expect(await usage(t)).toMatchObject({ day: 2 });
  });

  it('gives units back only when the provider certainly did not count them', async () => {
    const t = await tenant();
    script.set(t.providers[0]!, ['network_timeout', 'permanent']);
    const ids = await sendMany(t, 2);
    await run(t, ids[0]!);
    expect(await usage(t)).toMatchObject({ day: 0 });
    await run(t, ids[1]!);
    expect(await usage(t)).toMatchObject({ day: 1 });
  });

  it('never sends for money unless the project allows it', async () => {
    const t = await tenant(['fake', 'fake']);
    await setQuota(t, 0, { freeDailyLimit: 1, costPerThousand: 1 });
    await setQuota(t, 1, { costPerThousand: 1 });
    const ids = await sendMany(t, 3);
    await run(t, ids[0]!);
    await run(t, ids[1]!);
    expect(callsPer(t)).toEqual([1, 0]);
    expect((await read(t, ids[1]!)).status).toBe('deferred');
    await setProject(t, { allowPaidSending: true });
    await run(t, ids[2]!);
    expect(callsPer(t)).toEqual([2, 0]);
  });

  it('stops at the monthly spend limit', async () => {
    const t = await tenant();
    await setQuota(t, 0, { costPerThousand: 1000, monthlySpendLimit: 2 });
    await setProject(t, { allowPaidSending: true });
    for (const id of await sendMany(t, 3)) await run(t, id);
    expect(sent).toHaveLength(2);
  });

  it('spreads sends over time instead of exceeding the rate', async () => {
    const t = await tenant();
    await setQuota(t, 0, { ratePerSecond: 20 });
    const ids = await sendMany(t, 10);
    const startedAt = Date.now();
    await Promise.all(ids.map((id) => run(t, id)));
    expect(sent).toHaveLength(10);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(440);
  });
});

describe('routing', () => {
  const distribution = async (
    routingStrategy: RoutingStrategy,
    count: number,
    prepare: (t: Tenant) => Promise<unknown> = () => Promise.resolve(),
  ) => {
    const t = await tenant(['fake', 'fake', 'fake']);
    await setProject(t, { routingStrategy, allowPaidSending: true });
    await prepare(t);
    for (const id of await sendMany(t, count)) await run(t, id);
    return callsPer(t);
  };

  it('uses the first provider by priority', async () => {
    expect(await distribution('priority', 3)).toEqual([3, 0, 0]);
  });

  it('puts the default provider first', async () => {
    const result = distribution('priority', 2, (t) =>
      setProject(t, { defaultProviderId: t.providers[2]! }),
    );
    expect(await result).toEqual([0, 0, 2]);
  });

  it('rotates evenly', async () => {
    expect(await distribution('round_robin', 9)).toEqual([3, 3, 3]);
  });

  it('rotates by weight', async () => {
    const result = distribution('weighted_round_robin', 12, (t) =>
      db.withTenant(t.organizationId, (tx) =>
        tx.provider.update({ where: { id: t.providers[1]! }, data: { weight: 4 } }),
      ),
    );
    expect(await result).toEqual([2, 8, 2]);
  });

  it('prefers the provider with the most quota left', async () => {
    const result = distribution('quota', 6, async (t) => {
      await setQuota(t, 0, { dailyLimit: 10 });
      await setQuota(t, 1, { dailyLimit: 20 });
      await setQuota(t, 2, { dailyLimit: 0 });
    });
    expect(await result).toEqual([2, 4, 0]);
  });

  it('prefers free sending, then the cheapest', async () => {
    const result = distribution('cost', 4, async (t) => {
      await setQuota(t, 0, { costPerThousand: 2 });
      await setQuota(t, 1, { costPerThousand: 1 });
      await setQuota(t, 2, { costPerThousand: 5, freeDailyLimit: 1 });
    });
    expect(await result).toEqual([0, 3, 1]);
  });

  it('follows the rule of the domain before the project settings', async () => {
    const t = await tenant(['fake', 'fake']);
    await db.withTenant(t.organizationId, async (tx) => {
      const { organizationId } = t;
      const domain = await tx.domain.findFirstOrThrow();
      const rule = (domainId: string | null, index: number) =>
        tx.routingRule.create({
          data: {
            organizationId,
            projectId: t.projectId,
            domainId,
            strategy: 'priority',
            providers: { create: { organizationId, providerId: t.providers[index]!, priority: 1 } },
          },
        });
      await rule(null, 0);
      await rule(domain.id, 1);
    });
    await run(t, (await createEmail(t)).id);
    expect(callsPer(t)).toEqual([0, 1]);
  });

  it('uses only the requested provider', async () => {
    const t = await tenant(['fake', 'fake']);
    await run(t, (await createEmail(t, { requestedProviderId: t.providers[1]! })).id);
    expect(callsPer(t)).toEqual([0, 1]);
  });
});

describe('circuit breaker', () => {
  it('opens after repeated failures, tests with one email and closes again', async () => {
    const t = await tenant(['fake', 'fake']);
    const [first] = t.providers;
    script.set(first!, ['provider_unavailable']);
    for (const id of await sendMany(t, 8)) await settle(t, id);
    expect(callsPer(t)).toEqual([5, 8]);
    expect(await health(t)).toMatchObject({ circuitState: 'open', consecutiveFailures: 5 });

    await db.withTenant(t.organizationId, (tx) =>
      tx.providerHealth.update({
        where: { providerId: first! },
        data: { openedUntil: new Date(Date.now() - 1000) },
      }),
    );
    script.set(first!, ['hang']);
    const ids = await sendMany(t, 5);
    for (const id of ids) void run(t, id);
    await expect.poll(() => callsPer(t)[0], { timeout: 5000 }).toBe(6);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(callsPer(t)[0]).toBe(6);

    await db.withTenant(t.organizationId, (tx) =>
      tx.providerHealth.update({
        where: { providerId: first! },
        data: { openedUntil: new Date(Date.now() - 1000) },
      }),
    );
    script.set(first!, ['accept']);
    await settle(t, (await createEmail(t)).id);
    expect(await health(t)).toMatchObject({ circuitState: 'closed', consecutiveFailures: 0 });
  });

  it('opens at once for wrong credentials, but not for a bad recipient', async () => {
    const t = await tenant();
    script.set(t.providers[0]!, ['invalid_recipient', 'authentication']);
    for (const id of await sendMany(t, 2)) {
      expect((await health(t)).circuitState).toBe('closed');
      await run(t, id);
    }
    expect((await health(t)).circuitState).toBe('open');
  });
});

describe('suppression', () => {
  it('rejects without calling a provider', async () => {
    const t = await tenant();
    await db.withTenant(t.organizationId, (tx) =>
      tx.suppressionEntry.create({
        data: {
          organizationId: t.organizationId,
          email: 'someone@example.net',
          reason: 'manual',
          scopeKey: 'org:all',
        },
      }),
    );
    const { id } = await createEmail(t);
    expect((await settle(t, id)).status).toBe('rejected');
    expect(sent).toHaveLength(0);
  });
});

describe('provider events', () => {
  const report = (t: Tenant, event: Partial<ProviderEvent>, index = 0) =>
    db.withTenant(t.organizationId, (tx) =>
      tx.outboxEvent.create({
        data: {
          organizationId: t.organizationId,
          type: 'provider.event',
          aggregateId: t.providers[index]!,
          payload: {
            type: 'delivered',
            providerMessageId: null,
            emailId: null,
            eventId: null,
            recipient: 'someone@example.net',
            occurredAt: new Date().toISOString(),
            permanent: false,
            reason: null,
            ...event,
          },
        },
      }),
    );
  const apply = () => processProviderEvents(db, logger);
  async function accepted() {
    const t = await tenant(['fake', 'fake']);
    const { id } = await createEmail(t);
    await run(t, id);
    const providerMessageId = (await read(t, id)).attempts[0]!.providerMessageId!;
    return { t, id, providerMessageId };
  }

  it('marks an email as delivered once, and never goes back', async () => {
    const { t, id, providerMessageId } = await accepted();
    const occurredAt = new Date().toISOString();
    for (const type of ['delivered', 'delivered', 'accepted', 'deferred'] as const) {
      await report(t, { type, providerMessageId, occurredAt });
    }
    await Promise.all([apply(), apply()]);
    const email = await read(t, id);
    expect(email.status).toBe('delivered');
    expect(email.events.filter(({ type }) => type === 'delivered')).toHaveLength(1);
  });

  it('suppresses hard bounces and complaints', async () => {
    const { t, id, providerMessageId } = await accepted();
    await report(t, { type: 'bounced', permanent: true, providerMessageId, reason: '550 gone' });
    await apply();
    expect(await read(t, id)).toMatchObject({ status: 'bounced', lastErrorMessage: '550 gone' });
    const entries = await db.withTenant(t.organizationId, (tx) => tx.suppressionEntry.findMany());
    expect(entries).toMatchObject([{ email: 'someone@example.net', reason: 'hard_bounce' }]);
  });

  it('settles an unknown email through our own id', async () => {
    const t = await tenant();
    script.set(t.providers[0]!, ['unknown_outcome']);
    const { id } = await createEmail(t);
    expect((await settle(t, id)).status).toBe('unknown');
    await report(t, { type: 'delivered', emailId: id, providerMessageId: 'x' });
    await apply();
    expect((await read(t, id)).status).toBe('delivered');
  });

  it('ignores events of another provider and keeps early ones for later', async () => {
    const { t, id, providerMessageId } = await accepted();
    await report(t, { providerMessageId }, 1);
    await apply();
    expect((await read(t, id)).status).toBe('accepted');
    const left = await db.withTenant(t.organizationId, (tx) =>
      tx.outboxEvent.count({ where: { type: 'provider.event' } }),
    );
    expect(left).toBe(1);
  });

  it('keeps a delivery to several recipients when one of them bounces', () => {
    expect(nextStatus('delivered', 'bounced', 1)).toBe('bounced');
    expect(nextStatus('delivered', 'bounced', 2)).toBeNull();
    expect(nextStatus('failed', 'delivered', 1)).toBeNull();
  });
});

describe('project webhooks', () => {
  it('are signed, retried and delivered in the end', async () => {
    const received: { headers: Record<string, unknown>; body: string }[] = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        received.push({ headers: request.headers, body });
        response.writeHead(received.length === 1 ? 500 : 200).end();
      });
    }).listen(0, '127.0.0.1');
    await expect.poll(() => server.listening).toBe(true);
    const t = await tenant();
    const secret = generateWebhookSecret();
    const webhookId = randomUUID();
    const encrypted = keyring.encrypt(secret, webhookContext(webhookId));
    await db.withTenant(t.organizationId, (tx) =>
      tx.webhook.create({
        data: {
          id: webhookId,
          organizationId: t.organizationId,
          projectId: t.projectId,
          url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`,
          events: ['email.accepted'],
          secretKeyVersion: encrypted.keyVersion,
          secretCiphertext: encrypted.ciphertext,
        },
      }),
    );
    const { id } = await createEmail(t, { metadata: { order: 7 } });
    await run(t, id);
    const deliver = (settings = config) => deliverWebhooks(db, keyring, settings, logger);
    const makeDue = () =>
      db.withTenant(t.organizationId, (tx) =>
        tx.webhookDelivery.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1000) } }),
      );
    // Allowing a private mail server must not open private addresses to webhooks.
    await deliver({ ...config, ALLOW_PRIVATE_WEBHOOKS: false });
    expect(received).toHaveLength(0);
    await makeDue();
    await Promise.all([deliver(), deliver()]);
    expect(received).toHaveLength(1);
    await makeDue();
    await deliver();
    await deliver();
    server.close();
    expect(received).toHaveLength(2);
    const [{ headers, body }] = received.slice(1) as [(typeof received)[number]];
    expect(JSON.parse(body)).toMatchObject({
      type: 'email.accepted',
      data: { emailId: id, metadata: { order: 7 } },
    });
    const at = new Date(Number(headers['webhook-timestamp']) * 1000);
    expect(headers).toMatchObject(signWebhook(secret, headers['webhook-id'] as string, body, at));
    expect(received[0]!.headers['webhook-id']).toBe(headers['webhook-id']);
    const [delivery] = await db.withTenant(t.organizationId, (tx) => tx.webhookDelivery.findMany());
    expect(delivery).toMatchObject({ status: 'succeeded', attemptCount: 3, responseStatus: 200 });
  });
});

describe('mailboxes with returned emails', () => {
  const bounce = (messageId: string, recipient: string): ProviderEvent => ({
    type: 'bounced',
    providerMessageId: messageId,
    emailId: null,
    eventId: `5/${messageId}/${recipient}`,
    recipient,
    occurredAt: new Date().toISOString(),
    permanent: true,
    reason: '550 5.1.1 No such user',
  });

  it('settle emails, and block only addresses that got one', async () => {
    const t = await tenant(['generic_smtp']);
    const [providerId] = t.providers as [string];
    const inTenant = <T>(fn: (tx: Tx) => Promise<T>) => db.withTenant(t.organizationId, fn);
    const config = { host: 'h', port: 25, security: 'none', imapHost: 'h' };
    await inTenant((tx) => tx.provider.update({ where: { id: providerId }, data: { config } }));
    const single = await createEmail(t);
    const several = await createEmail(t, { to: ['a@example.net', 'b@example.net'] });
    for (const email of [single, several]) await run(t, email.id);

    const positions: unknown[] = [];
    const results = [
      [
        // A forwarded email returns with an unknown address.
        bounce(single.messageId, 'forwarded@elsewhere.net'),
        bounce(several.messageId, 'victim@elsewhere.net'),
        bounce('other-app@example.com', 'c@example.net'),
      ],
      [bounce(several.messageId, 'B@example.net')],
    ];
    const reader = () => ({
      ...open({ id: providerId }),
      readBounces: (position: unknown) => {
        positions.push(position);
        const events = results.shift();
        if (!events) return Promise.reject(new ProviderError('authentication', 'Wrong password'));
        const lastUid = positions.length * 10;
        const next = { uidValidity: '5', lastUid };
        return Promise.resolve({ position: next, events, hasMore: results.length > 0 });
      },
    });
    await readMailboxes(db, reader, 60, logger);
    expect(positions).toEqual([null, { uidValidity: '5', lastUid: 10 }]);
    expect((await read(t, single.id)).status).toBe('bounced');
    const blocked = await inTenant((tx) => tx.suppressionEntry.findMany());
    expect(blocked.map(({ email }) => email).sort()).toEqual([
      'b@example.net',
      'someone@example.net',
    ]);

    // Another worker has just looked.
    await readMailboxes(db, reader, 60, logger);
    expect(positions).toHaveLength(2);
    await readMailboxes(db, reader, 0, logger);
    expect(positions.at(-1)).toEqual({ uidValidity: '5', lastUid: 20 });
    const mailbox = await inTenant((tx) => tx.providerMailbox.findFirst());
    expect(mailbox).toMatchObject({ lastUid: 20n, lastError: 'Wrong password' });
  });
});

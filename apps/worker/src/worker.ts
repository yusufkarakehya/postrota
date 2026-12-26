import { randomUUID } from 'node:crypto';
import type { Database } from '@postrota/database';
import type { OpenProvider } from '@postrota/email-providers';
import { WORKER_TIMEOUT_MS, WORKERS_KEY, type Keyring } from '@postrota/shared';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Config } from './config.js';
import { dispatchOutbox } from './dispatcher.js';
import { purgeExpired, recoverAbandoned, requeueOverdue } from './maintenance.js';
import { readMailboxes } from './mailboxes.js';
import { observeQueues } from './metrics.js';
import { EmailProcessor } from './processor.js';
import { processProviderEvents } from './provider-events.js';
import { EmailQueues, PRIORITIES, queueName, type EmailJob } from './queues.js';
import { QuotaService } from './quota.js';
import { deliverWebhooks } from './webhooks.js';

const DISPATCH_MS = 250;
const EVENTS_MS = 1000;
const RECOVERY_MS = 15_000;
const PURGE_MS = 15 * 60_000;
const MAILBOX_MS = 60_000;

export interface RunningWorker {
  isReady(): Promise<boolean>;
  /** Stops taking work and waits for emails that are being sent. */
  stop(): Promise<void>;
}

export function startWorker(
  config: Config,
  db: Database,
  open: OpenProvider,
  keyring: Keyring,
  logger: Logger,
): RunningWorker {
  const queues = new EmailQueues(config.REDIS_URL);
  const concurrency = {
    high: config.CONCURRENCY_HIGH,
    normal: config.CONCURRENCY_NORMAL,
    bulk: config.CONCURRENCY_BULK,
  };
  // Blocking reads need their own connection without a retry limit.
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  connection.on('error', (error) => logger.error({ err: error }, 'Redis connection failed'));
  const processor = new EmailProcessor(
    db,
    open,
    new QuotaService(connection),
    keyring,
    config,
    logger,
  );
  const workers = PRIORITIES.map((priority) => {
    const worker = new Worker<EmailJob>(
      queueName(priority),
      ({ data }) => processor.process(data.organizationId, data.emailId),
      { connection, concurrency: concurrency[priority] },
    );
    worker.on('error', (error) => logger.error({ err: error }, 'Queue worker failed'));
    worker.on('failed', (job, error) =>
      logger.error({ err: error, emailId: job?.data.emailId }, 'Email job failed'),
    );
    return worker;
  });

  observeQueues(queues);

  const id = randomUUID();
  let lastDispatchAt = Date.now();
  const loops = [
    // Lets the dashboard warn when no worker is running.
    loop('heartbeat', WORKER_TIMEOUT_MS / 3, logger, async () => {
      const now = Date.now();
      await connection.zadd(WORKERS_KEY, now, id);
      await connection.zremrangebyscore(WORKERS_KEY, 0, now - WORKER_TIMEOUT_MS);
    }),
    loop('dispatch', DISPATCH_MS, logger, async () => {
      while (await dispatchOutbox(db, queues));
      lastDispatchAt = Date.now();
    }),
    loop('provider events', EVENTS_MS, logger, async () => {
      while (await processProviderEvents(db, logger));
    }),
    loop('webhooks', EVENTS_MS, logger, async () => {
      while (await deliverWebhooks(db, keyring, config, logger));
    }),
    loop('mailboxes', MAILBOX_MS, logger, () =>
      // A little less than the interval, or every second round would come too early.
      readMailboxes(db, open, (MAILBOX_MS / 1000) * 0.9, logger),
    ),
    loop('recovery', RECOVERY_MS, logger, async () => {
      await recoverAbandoned(db, config, logger);
      await requeueOverdue(db, queues);
    }),
    loop('purge', PURGE_MS, logger, () => purgeExpired(db, config)),
  ];

  return {
    async isReady() {
      const redisUp = await queues.ping().then(
        () => true,
        () => false,
      );
      return redisUp && Date.now() - lastDispatchAt < 30_000;
    },
    async stop() {
      await Promise.all(loops.map((stop) => stop()));
      await Promise.all(workers.map((worker) => worker.close()));
      await connection.zrem(WORKERS_KEY, id).catch(() => undefined);
      await queues.close();
      connection.disconnect();
    },
  };
}

/** Repeats a task without overlap. Returns a function that stops it and waits for the last run. */
function loop(name: string, intervalMs: number, logger: Logger, task: () => Promise<void>) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running = Promise.resolve();
  const run = () => {
    running = task()
      .catch((error: unknown) => logger.error({ err: error, task: name }, 'Background task failed'))
      .then(() => {
        if (!stopped) timer = setTimeout(run, intervalMs);
      });
  };
  run();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}

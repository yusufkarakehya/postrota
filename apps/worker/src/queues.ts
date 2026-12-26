import { Queue, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';

export const PRIORITIES = ['high', 'normal', 'bulk'] as const;
export type Priority = (typeof PRIORITIES)[number];

/** A pointer to the database row. Everything else is read when the job runs. */
export interface EmailJob {
  emailId: string;
  organizationId: string;
}
export interface QueuedEmail extends EmailJob {
  priority: Priority;
  /** When the email is due. Tells its successive jobs apart. */
  dueAt: number;
}

export const queueName = (priority: Priority) => `postrota-email-${priority}`;

/** Covers database outages. Provider failures are scheduled through the outbox instead. */
const JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 1000 },
  // A finished job would block its id, and with it the recovery of a lost email.
  removeOnComplete: true,
  removeOnFail: true,
};

export class EmailQueues {
  // Fails fast instead of buffering: the outbox keeps the event until Redis is back.
  private readonly connection: Redis;
  private readonly queues: Record<Priority, Queue<EmailJob>>;

  constructor(redisUrl: string) {
    this.connection = new Redis(redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    this.connection.on('error', () => undefined);
    const open = (priority: Priority) => {
      const queue = new Queue<EmailJob>(queueName(priority), { connection: this.connection });
      queue.on('error', () => undefined);
      return queue;
    };
    this.queues = { high: open('high'), normal: open('normal'), bulk: open('bulk') };
  }

  /** Adding an email twice for the same due time has no effect while the first job exists. */
  async add(emails: QueuedEmail[]): Promise<void> {
    for (const priority of PRIORITIES) {
      const jobs = emails
        .filter((email) => email.priority === priority)
        .map(({ emailId, organizationId, dueAt }) => ({
          name: 'process',
          data: { emailId, organizationId },
          opts: { ...JOB_OPTIONS, jobId: `${emailId}-${dueAt}` },
        }));
      if (jobs.length > 0) await this.queues[priority].addBulk(jobs);
    }
  }

  ping = () => this.connection.ping();

  sizes = async () =>
    Promise.all(
      PRIORITIES.map(async (priority) => ({
        queue: priority,
        waiting: await this.queues[priority].getWaitingCount(),
        active: await this.queues[priority].getActiveCount(),
      })),
    );

  async close(): Promise<void> {
    await Promise.all(Object.values(this.queues).map((queue) => queue.close()));
    this.connection.disconnect();
  }
}

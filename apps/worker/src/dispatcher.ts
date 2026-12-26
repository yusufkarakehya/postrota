import type { Database } from '@postrota/database';
import { PRIORITIES, type EmailQueues, type Priority } from './queues.js';

const BATCH = 200;

interface OutboxRow {
  id: string;
  organizationId: string;
  aggregateId: string;
  payload: { priority: Priority; dueAt: number };
}

/**
 * Moves due outbox events into the queue. The rows are deleted only after Redis has the jobs, so
 * a crash in between repeats them, which the job ids make harmless.
 */
export async function dispatchOutbox(db: Database, queues: EmailQueues): Promise<boolean> {
  return db.withSystem(async (tx) => {
    const rows = await tx.$queryRaw<OutboxRow[]>`
      SELECT id, "organizationId", "aggregateId", payload FROM outbox_events
      WHERE type = 'email.process' AND "availableAt" <= now()
      ORDER BY "availableAt" LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return false;
    await queues.add(
      rows.map(({ aggregateId, organizationId, payload }) => ({
        emailId: aggregateId,
        organizationId,
        priority: PRIORITIES.includes(payload.priority) ? payload.priority : 'normal',
        dueAt: payload.dueAt,
      })),
    );
    await tx.outboxEvent.deleteMany({ where: { id: { in: rows.map(({ id }) => id) } } });
    return rows.length === BATCH;
  });
}

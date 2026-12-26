import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import type { EmailQueues } from './queues.js';

export const registry = new Registry();
collectDefaultMetrics({ register: registry });
const registers = [registry];

export const attemptsTotal = new Counter({
  name: 'postrota_email_attempts_total',
  help: 'Finished sending attempts by provider type and outcome',
  labelNames: ['provider', 'outcome'] as const,
  registers,
});

export const attemptDuration = new Histogram({
  name: 'postrota_email_attempt_duration_seconds',
  help: 'How long providers take to answer',
  labelNames: ['provider'] as const,
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers,
});

export const webhooksTotal = new Counter({
  name: 'postrota_webhook_deliveries_total',
  help: 'Webhook delivery attempts by result',
  labelNames: ['result'] as const,
  registers,
});

export function observeQueues(queues: EmailQueues): void {
  registry.removeSingleMetric('postrota_queue_jobs');
  new Gauge({
    name: 'postrota_queue_jobs',
    help: 'Emails in Redis by queue and state',
    labelNames: ['queue', 'state'] as const,
    registers,
    async collect() {
      for (const { queue, waiting, active } of await queues.sizes()) {
        this.set({ queue, state: 'waiting' }, waiting);
        this.set({ queue, state: 'active' }, active);
      }
    },
  });
}

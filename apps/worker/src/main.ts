import { createServer } from 'node:http';
import { createDatabase } from '@postrota/database';
import { createProviderOpener } from '@postrota/email-providers';
import { hashToken, Keyring, tokenMatchesHash } from '@postrota/shared';
import { startTracing } from '@postrota/shared/tracing';
import { pino } from 'pino';
import { loadConfig } from './config.js';
import { registry } from './metrics.js';
import { startWorker } from './worker.js';

const config = loadConfig();
const stopTracing = startTracing('postrota-worker');
const logger = pino({ level: config.LOG_LEVEL });
const db = createDatabase(config.DATABASE_URL);
await db.assertRestrictedRole();

const keyring = new Keyring(config.ENCRYPTION_KEYS);
const open = createProviderOpener(keyring, {
  allowPrivateNetwork: config.ALLOW_PRIVATE_NETWORK,
  allowFake: config.NODE_ENV !== 'production',
  timeoutMs: config.SEND_TIMEOUT_SECONDS * 1000,
});
const worker = startWorker(config, db, open, keyring, logger);

const hasMetricsAccess = (authorization = '') =>
  config.METRICS_TOKEN !== undefined &&
  tokenMatchesHash(authorization.replace(/^Bearer /i, ''), hashToken(config.METRICS_TOKEN));

const health = createServer((request, response) => {
  const reply = (ok: boolean) =>
    response
      .writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ status: ok ? 'ok' : 'unavailable' }));
  if (request.url === '/health/live') reply(true);
  else if (request.url === '/health/ready') void worker.isReady().then(reply);
  else if (request.url === '/metrics' && hasMetricsAccess(request.headers.authorization)) {
    void registry.metrics().then(
      (text) => response.writeHead(200, { 'Content-Type': registry.contentType }).end(text),
      () => reply(false),
    );
  } else response.writeHead(404).end();
}).listen(config.WORKER_PORT, '0.0.0.0');
logger.info('Worker started');

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    logger.info('Worker is stopping');
    health.close();
    void worker
      .stop()
      .then(() => db.client.$disconnect())
      .then(stopTracing)
      .then(() => process.exit(0));
  });
}

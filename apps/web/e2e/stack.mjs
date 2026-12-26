/**
 * Starts the whole platform for the browser tests: an empty database, the API, a worker and the
 * production build of the dashboard. Only the fake provider is used, so nothing leaves the machine.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ADMIN, ENCRYPTION_KEYS, PORTS } from './settings.mjs';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const requireFromApi = createRequire(path('../../api/package.json'));

const host = process.env.TEST_DATABASE_HOST ?? 'localhost:55440';
const ownerUrl =
  process.env.E2E_DATABASE_OWNER_URL ??
  `postgresql://postrota:postrota_owner_dev@${host}/postrota_e2e_test`;
const databaseUrl =
  process.env.E2E_DATABASE_URL ??
  `postgresql://postrota_app:postrota_app_dev@${host}/postrota_e2e_test`;
const redisUrl = process.env.E2E_REDIS_URL ?? 'redis://:postrota_redis_dev@localhost:56380/13';
if (!new URL(ownerUrl).pathname.endsWith('_test')) {
  throw new Error('The browser tests wipe their database, so its name must end with _test');
}

const { createDatabase } = await import('../../../packages/database/dist/src/index.js');
const setup = () =>
  execFileSync(process.execPath, [path('../../../packages/database/dist/scripts/setup.js')], {
    env: {
      ...process.env,
      DATABASE_OWNER_URL: ownerUrl,
      SEED_ADMIN_EMAIL: ADMIN.email,
      SEED_ADMIN_PASSWORD: ADMIN.password,
      SEED_ORGANIZATION_NAME: 'Deneme',
    },
    stdio: 'ignore',
  });
setup();
const owner = createDatabase(ownerUrl);
await owner.client.$executeRawUnsafe('TRUNCATE users, organizations, system_settings CASCADE');
await owner.client.$disconnect();
setup();

const { Redis } = requireFromApi('ioredis');
const redis = new Redis(redisUrl);
await redis.flushdb();
await redis.quit();

const env = {
  ...process.env,
  NODE_ENV: 'development',
  LOG_LEVEL: 'warn',
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisUrl,
  JWT_SECRET: 'e2e-only-e2e-only-e2e-only-e2e-only',
  ENCRYPTION_KEYS,
  PORT: String(PORTS.api),
  WORKER_PORT: String(PORTS.worker),
  API_PUBLIC_URL: `http://localhost:${PORTS.api}`,
  PANEL_URL: `http://localhost:${PORTS.web}`,
};
const children = [];
const stop = () => {
  for (const child of children) child.kill();
  process.exit();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
function start(args, options) {
  const child = spawn(process.execPath, args, { stdio: 'inherit', ...options });
  child.on('exit', stop);
  children.push(child);
}

start([path('../../api/dist/main.js')], { env });
start([path('../../worker/dist/main.js')], { env });
const apiUrl = `http://127.0.0.1:${PORTS.api}`;
while (!(await fetch(`${apiUrl}/health/ready`).catch(() => null))?.ok) {
  await new Promise((resolve) => setTimeout(resolve, 200));
}
const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
start([next, 'start', '--port', String(PORTS.web), '--hostname', 'localhost'], {
  cwd: path('..'),
  env: { ...process.env, NODE_ENV: 'production', API_INTERNAL_URL: apiUrl },
});

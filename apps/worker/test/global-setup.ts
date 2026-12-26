import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@postrota/database';
import { Redis } from 'ioredis';
import { TEST_ENV } from './env.js';

/** Uses its own database, because the API tests run at the same time. */
export default async function setup() {
  for (const url of [TEST_ENV.databaseUrl, TEST_ENV.ownerUrl]) {
    if (!new URL(url).pathname.endsWith('_test')) {
      throw new Error('Tests wipe their database, so its name must end with _test');
    }
  }
  const script = fileURLToPath(
    new URL('../../../packages/database/dist/scripts/setup.js', import.meta.url),
  );
  execFileSync(process.execPath, [script], {
    env: { ...process.env, DATABASE_OWNER_URL: TEST_ENV.ownerUrl, SEED_ADMIN_EMAIL: '' },
    stdio: 'pipe',
  });
  const owner = createDatabase(TEST_ENV.ownerUrl);
  await owner.client.$executeRaw`TRUNCATE users, organizations, outbox_events CASCADE`;
  await owner.client.$disconnect();
  const redis = new Redis(TEST_ENV.redisUrl);
  await redis.flushdb();
  await redis.quit();
}

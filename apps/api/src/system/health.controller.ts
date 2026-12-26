import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Database } from '@postrota/database';
import { AppError } from '@postrota/shared';
import type { Redis } from 'ioredis';
import { Public, Unlimited } from '../access/access.js';
import { DATABASE, REDIS } from '../infra/infra.module.js';

const TIMEOUT_MS = 2000;

async function isUp(check: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), TIMEOUT_MS);
  });
  const up = check.then(
    () => true,
    () => false,
  );
  return Promise.race([up, timeout]).finally(() => clearTimeout(timer));
}

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Unlimited()
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Public()
  @Get('ready')
  async ready() {
    const [database, redis] = await Promise.all([
      isUp(this.db.client.$queryRaw`SELECT 1`),
      isUp(this.redis.ping()),
    ]);
    if (!database || !redis) {
      throw new AppError('service_unavailable', 'Not ready', { database, redis });
    }
    return { status: 'ok' };
  }
}

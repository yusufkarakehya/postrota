import {
  Global,
  Inject,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { createDatabase, type Database } from '@postrota/database';
import { createProviderOpener } from '@postrota/email-providers';
import { Keyring } from '@postrota/shared';
import { Redis } from 'ioredis';
import { CONFIG, type Config } from '../config.js';
import { AuditService } from './audit.service.js';
import { DnsResolver } from './dns-resolver.js';
import { RateLimiter } from './rate-limiter.js';

export const DATABASE = Symbol('DATABASE');
export const REDIS = Symbol('REDIS');
export const OPEN_PROVIDER = Symbol('OPEN_PROVIDER');

@Global()
@Module({})
export class InfraModule implements OnApplicationShutdown {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  static register(config: Config): DynamicModule {
    return {
      module: InfraModule,
      providers: [
        { provide: CONFIG, useValue: config },
        {
          provide: DATABASE,
          useFactory: async () => {
            const db = createDatabase(config.DATABASE_URL);
            await db.assertRestrictedRole();
            return db;
          },
        },
        {
          provide: REDIS,
          useFactory: () => {
            const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
            // Commands reject on their own; without a listener ioredis prints every reconnect.
            redis.on('error', () => undefined);
            return redis;
          },
        },
        { provide: Keyring, useFactory: () => new Keyring(config.ENCRYPTION_KEYS) },
        {
          provide: OPEN_PROVIDER,
          inject: [Keyring],
          useFactory: (keyring: Keyring) =>
            createProviderOpener(keyring, {
              allowPrivateNetwork: config.ALLOW_PRIVATE_NETWORK,
              allowFake: config.NODE_ENV !== 'production',
              timeoutMs: 15_000,
            }),
        },
        DnsResolver,
        AuditService,
        { provide: RateLimiter, inject: [REDIS], useFactory: (r: Redis) => new RateLimiter(r) },
      ],
      exports: [
        CONFIG,
        DATABASE,
        REDIS,
        OPEN_PROVIDER,
        Keyring,
        DnsResolver,
        AuditService,
        RateLimiter,
      ],
    };
  }

  async onApplicationShutdown() {
    this.redis.disconnect();
    await this.db.client.$disconnect();
  }
}

export const TEST_ENV = {
  databaseUrl:
    process.env.TEST_DATABASE_URL ??
    'postgresql://bitig_app:bitig_app_dev@localhost:55440/bitig_test',
  ownerUrl:
    process.env.TEST_DATABASE_OWNER_URL ??
    'postgresql://bitig:bitig_owner_dev@localhost:55440/bitig_test',
  redisUrl: process.env.TEST_REDIS_URL ?? 'redis://:bitig_redis_dev@localhost:56380/15',
};

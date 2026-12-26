export const TEST_ENV = {
  databaseUrl:
    process.env.TEST_WORKER_DATABASE_URL ??
    'postgresql://postrota_app:postrota_app_dev@localhost:55440/postrota_worker_test',
  ownerUrl:
    process.env.TEST_WORKER_DATABASE_OWNER_URL ??
    'postgresql://postrota:postrota_owner_dev@localhost:55440/postrota_worker_test',
  redisUrl: process.env.TEST_WORKER_REDIS_URL ?? 'redis://:postrota_redis_dev@localhost:56380/14',
};

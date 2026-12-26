import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');
const positive = z.coerce.number().int().positive();

/** Compose passes a variable that is not set as an empty string. */
const optional = <T extends z.ZodType>(type: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), type.optional());

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    WORKER_PORT: positive.default(4101),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    ENCRYPTION_KEYS: z.string().min(1),
    ALLOW_PRIVATE_NETWORK: flag.default(false),
    /** Lets project webhooks use http and private addresses. */
    ALLOW_PRIVATE_WEBHOOKS: flag.default(false),
    /** Needed as a bearer token to read /metrics. Without it there are no metrics. */
    METRICS_TOKEN: optional(z.string().min(16)),
    /** Emails processed at once by this worker, per queue. */
    CONCURRENCY_HIGH: positive.default(10),
    CONCURRENCY_NORMAL: positive.default(10),
    CONCURRENCY_BULK: positive.default(5),
    MAX_ATTEMPTS: positive.default(8),
    RETRY_BASE_SECONDS: z.coerce.number().positive().default(30),
    RETRY_MAX_SECONDS: positive.default(3600),
    /** Longest time a provider may take. The lease of a claimed email is four times as long. */
    SEND_TIMEOUT_SECONDS: positive.default(30),
    /** An email that could not be sent this long after it was due is given up. */
    MAX_QUEUE_HOURS: positive.default(72),
    CIRCUIT_FAILURE_THRESHOLD: positive.default(5),
    CIRCUIT_OPEN_SECONDS: positive.default(60),
    WEBHOOK_MAX_ATTEMPTS: positive.default(10),
    /** Projects can override this. */
    BODY_RETENTION_DAYS: z.coerce.number().int().min(0).default(7),
  })
  .refine((env) => env.NODE_ENV !== 'production' || !/^1:0{64}$/.test(env.ENCRYPTION_KEYS), {
    message: 'ENCRYPTION_KEYS still has the example value',
    path: ['ENCRYPTION_KEYS'],
  });

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  return result.data;
}

import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

const origin = z.url({ protocol: /^https?$/ }).transform((value) => value.replace(/\/+$/, ''));

/** Compose passes a variable that is not set as an empty string. */
const optional = <T extends z.ZodType>(type: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), type.optional());

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** Where applications, mail clients and providers reach this API. */
    API_PUBLIC_URL: origin.default('http://localhost:4100'),
    /** Where people open the dashboard. Used in invitation and password emails. */
    PANEL_URL: origin.default('http://localhost:3100'),
    PORT: z.coerce.number().int().positive().default(4100),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    JWT_SECRET: z.string().min(32),
    /** Versioned keys for provider credentials: "1:<64 hex>". Losing them loses the credentials. */
    ENCRYPTION_KEYS: z.string().min(1),
    /** Lets SMTP and Postal providers use private addresses, e.g. a relay on the same network. */
    ALLOW_PRIVATE_NETWORK: flag.default(false),
    /** Lets project webhooks use http and private addresses. */
    ALLOW_PRIVATE_WEBHOOKS: flag.default(false),
    ALLOW_REGISTRATION: flag.default(false),
    SWAGGER_ENABLED: flag.default(false),
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      ),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    /** Needed to read /metrics. Without it there are no metrics. */
    METRICS_TOKEN: optional(z.string().min(16)),
    /** Requests per minute for one IP address or one API key. */
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  })
  .refine((env) => env.NODE_ENV !== 'production' || !/^1:0{64}$/.test(env.ENCRYPTION_KEYS), {
    message: 'ENCRYPTION_KEYS still has the example value',
    path: ['ENCRYPTION_KEYS'],
  })
  .refine((env) => env.NODE_ENV !== 'production' || !env.JWT_SECRET.startsWith('dev-only'), {
    message: 'JWT_SECRET still has the example value',
    path: ['JWT_SECRET'],
  });

export type Config = z.infer<typeof schema>;
export const CONFIG = Symbol('CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

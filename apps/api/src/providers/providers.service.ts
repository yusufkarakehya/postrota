import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { loadQuotaStates, type Database, type Prisma, type Tx } from '@postrota/database';
import {
  credentialContext,
  PROVIDER_TYPES,
  ProviderError,
  providerDefinition,
  type EmailProvider,
  type OpenProvider,
  webhookSecretContext,
} from '@postrota/email-providers';
import {
  AppError,
  effectiveLimits,
  generateToken,
  Keyring,
  notFound,
  QUOTA_PERIODS,
  quotaKey,
} from '@postrota/shared';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { pageArgs, toPage, type PageQuery } from '../common/pagination.js';
import { CONFIG, type Config } from '../config.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE, OPEN_PROVIDER, REDIS } from '../infra/infra.module.js';
import { RateLimiter } from '../infra/rate-limiter.js';
import type {
  CorrectUsageDto,
  CreateProviderDto,
  QuotaDto,
  TestEmailDto,
  UpdateProviderDto,
} from './providers.dto.js';

const PROVIDER = {
  id: true,
  name: true,
  type: true,
  enabled: true,
  priority: true,
  weight: true,
  config: true,
  createdAt: true,
  updatedAt: true,
  credential: { select: { updatedAt: true, webhookKeyVersion: true } },
  quota: true,
  health: { omit: { providerId: true, organizationId: true, updatedAt: true } },
  mailbox: { select: { checkedAt: true, lastError: true } },
} as const;

/** The user chooses which server gets the credentials of these types. */
const CUSTOM_HOST: ReadonlySet<string> = new Set(['generic_smtp', 'postal']);

type Row = Prisma.ProviderGetPayload<{ select: typeof PROVIDER }>;

async function present(tx: Tx, rows: Row[]) {
  const states = await loadQuotaStates(tx, rows, true, new Date());
  return rows.map(({ credential, quota, mailbox, ...provider }) => {
    const { windows, used, limits, settings, ratePerSecond, refundOnFailure } = states.get(
      provider.id,
    )!;
    const free = effectiveLimits(settings, false);
    const definition = providerDefinition(provider.type);
    const { capabilities, webhook } = definition;
    return {
      ...provider,
      credentialsUpdatedAt: credential?.updatedAt ?? null,
      capabilities: { ...capabilities, webhooks: webhook !== undefined },
      webhook: webhook && {
        path: `/webhooks/providers/${provider.id}`,
        secret: webhook.secret,
        isConfigured: credential?.webhookKeyVersion != null,
      },
      /** Null unless returned emails are read from a mailbox. */
      mailbox: definition.hasMailbox(provider.config)
        ? { checkedAt: mailbox?.checkedAt ?? null, lastError: mailbox?.lastError ?? null }
        : null,
      quota: quota && {
        ratePerSecond,
        refundOnFailure,
        hourlyLimit: settings.hourlyLimit,
        dailyLimit: settings.dailyLimit,
        monthlyLimit: settings.monthlyLimit,
        freeDailyLimit: settings.freeDailyLimit,
        freeMonthlyLimit: settings.freeMonthlyLimit,
        costPerThousand: settings.costPerThousand,
        monthlySpendLimit: settings.monthlySpendLimit,
        resetTimezone: settings.resetTimezone,
        monthlyResetDay: settings.monthlyResetDay,
      },
      usage: QUOTA_PERIODS.map((period) => ({
        period,
        used: used[period],
        limit: limits?.[period] ?? null,
        /** For projects that may not spend money. */
        freeLimit: free ? free[period] : 0,
        resetsAt: windows[period].end,
      })),
    };
  });
}

/** Reports which field is wrong, never its value: it may be a secret. */
function parse(field: string, schema: z.ZodType, value: unknown): Prisma.InputJsonObject {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(
      'validation_failed',
      'Request validation failed',
      result.error.issues.map(({ path, message }) => ({
        field: [field, ...path].join('.'),
        errors: [message],
      })),
    );
  }
  return result.data as Prisma.InputJsonObject;
}

@Injectable()
export class ProvidersService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(OPEN_PROVIDER) private readonly open: OpenProvider,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly keyring: Keyring,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, page: PageQuery) {
    const rows = await this.db.withTenant(orgId, async (tx) =>
      present(tx, await tx.provider.findMany({ ...pageArgs(page), select: PROVIDER })),
    );
    return toPage(rows, page);
  }

  get(orgId: string, providerId: string) {
    return this.db.withTenant(orgId, (tx) => this.show(tx, providerId));
  }

  /** What each provider needs. The dashboard builds its forms from these schemas. */
  types() {
    const isUsable = (type: string) => type !== 'fake' || this.config.NODE_ENV !== 'production';
    return {
      data: PROVIDER_TYPES.filter(isUsable).map((type) => {
        const { config, credentials, capabilities, webhook } = providerDefinition(type);
        return {
          type,
          capabilities,
          webhookSecret: webhook?.secret ?? null,
          config: z.toJSONSchema(config, { io: 'input' }),
          credentials: z.toJSONSchema(credentials, { io: 'input' }),
        };
      }),
    };
  }

  create(orgId: string, dto: CreateProviderDto, actor: Actor) {
    if (dto.type === 'fake' && this.config.NODE_ENV === 'production') {
      throw new AppError('validation_failed', 'The fake provider is not available in production');
    }
    const { type, name, config = {}, credentials = {}, priority, weight, enabled } = dto;
    const definition = providerDefinition(type);
    const parsedConfig = parse('config', definition.config, config);
    const parsedCredentials = parse('credentials', definition.credentials, credentials);
    return this.db.withTenant(orgId, async (tx) => {
      const { id } = await tx.provider.create({
        data: {
          organizationId: orgId,
          type,
          name,
          config: parsedConfig,
          ...(priority !== undefined && { priority }),
          ...(weight !== undefined && { weight }),
          ...(enabled !== undefined && { enabled }),
          health: { create: { organizationId: orgId } },
        },
      });
      await this.storeCredentials(tx, orgId, id, parsedCredentials);
      await this.record(tx, actor, 'provider.created', orgId, id, { name, type });
      return this.show(tx, id);
    });
  }

  update(orgId: string, providerId: string, dto: UpdateProviderDto, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const { type } = await this.find(tx, providerId);
      const definition = providerDefinition(type);
      const { config, credentials, ...fields } = dto;
      if (credentials) {
        const parsed = parse('credentials', definition.credentials, credentials);
        await this.storeCredentials(tx, orgId, providerId, parsed);
      } else if (config && CUSTOM_HOST.has(type)) {
        // Otherwise stored credentials could be read by pointing them at another server.
        throw new AppError('validation_failed', 'Enter the credentials again to change the server');
      }
      await tx.provider.update({
        where: { id: providerId },
        data: { ...fields, ...(config && { config: parse('config', definition.config, config) }) },
      });
      // Another mailbox counts its messages differently.
      if (config) await tx.providerMailbox.deleteMany({ where: { providerId } });
      await this.record(tx, actor, 'provider.updated', orgId, providerId, {
        fields: Object.keys(dto).join(','),
      });
      return this.show(tx, providerId);
    });
  }

  setQuota(orgId: string, providerId: string, dto: QuotaDto, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      await this.find(tx, providerId);
      await tx.providerQuota.upsert({
        where: { providerId },
        create: { providerId, organizationId: orgId, ...dto },
        update: { ...dto },
      });
      await this.record(tx, actor, 'provider.quota_set', orgId, providerId, { ...dto });
      return this.show(tx, providerId);
    });
  }

  /** For emails that were sent past Postrota, or when the provider counts differently. */
  async correctUsage(
    orgId: string,
    providerId: string,
    { period, used }: CorrectUsageDto,
    actor: Actor,
  ) {
    const key = await this.db.withTenant(orgId, async (tx) => {
      const provider = await this.find(tx, providerId);
      const states = await loadQuotaStates(tx, [provider], true, new Date());
      const { start } = states.get(providerId)!.windows[period];
      await tx.$executeRaw`
        INSERT INTO provider_usage ("providerId", "organizationId", period, "periodStart", adjustment, "updatedAt")
        VALUES (${providerId}::uuid, ${orgId}::uuid, ${period}::"UsagePeriod", ${start}, ${used}::int, now())
        ON CONFLICT ("providerId", period, "periodStart")
        DO UPDATE SET adjustment = ${used}::int - provider_usage.used, "updatedAt" = now()`;
      await this.record(tx, actor, 'provider.usage_corrected', orgId, providerId, { period, used });
      return quotaKey(providerId, period, start);
    });
    // The next reservation counts on from the database.
    await this.redis.del(key);
    return this.get(orgId, providerId);
  }

  /** Lets a paused provider be used again at once, e.g. after fixing its credentials. */
  resetCircuit(orgId: string, providerId: string, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      await this.find(tx, providerId);
      await tx.providerHealth.updateMany({
        where: { providerId },
        data: { circuitState: 'closed', consecutiveFailures: 0, openedUntil: null },
      });
      await this.record(tx, actor, 'provider.circuit_reset', orgId, providerId, {});
      return this.show(tx, providerId);
    });
  }

  /** Returns the secret only when Postrota made it, because then it has to be entered elsewhere. */
  setWebhookSecret(orgId: string, providerId: string, given: string | undefined, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const { type, credential } = await this.find(tx, providerId);
      const { webhook } = providerDefinition(type);
      if (!webhook || !credential) {
        throw new AppError('validation_failed', 'This provider does not report deliveries');
      }
      if ((webhook.secret === 'provided') !== (given !== undefined)) {
        throw new AppError(
          'validation_failed',
          given === undefined
            ? 'Enter the secret from the dashboard of the provider'
            : 'Postrota makes the secret for this provider',
        );
      }
      const secret = given ?? generateToken();
      const sealed = this.keyring.encrypt(secret, webhookSecretContext(providerId));
      await tx.providerCredential.update({
        where: { providerId },
        data: { webhookKeyVersion: sealed.keyVersion, webhookCiphertext: sealed.ciphertext },
      });
      await this.record(tx, actor, 'provider.webhook_secret_set', orgId, providerId, {});
      return { secret: given === undefined ? secret : null };
    });
  }

  /** What the provider itself says is left. */
  async remoteQuota(orgId: string, providerId: string) {
    await this.limiter.consume(`provider-test:${orgId}`, 30, 60 * 60);
    return this.attempt(orgId, providerId, async (provider) => ({
      status: 'ok' as const,
      quota: (await provider.getQuota?.()) ?? null,
    }));
  }

  remove(orgId: string, providerId: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      const { name } = await this.find(tx, providerId);
      await tx.provider.delete({ where: { id: providerId } });
      await this.record(tx, actor, 'provider.deleted', orgId, providerId, { name });
    });
  }

  async verify(orgId: string, providerId: string) {
    await this.limiter.consume(`provider-test:${orgId}`, 30, 60 * 60);
    return this.attempt(orgId, providerId, async (provider) => ({
      status: await provider.verifyConnection(),
    }));
  }

  async sendTestEmail(orgId: string, providerId: string, dto: TestEmailDto, actor: Actor) {
    await this.limiter.consume(`provider-test:${orgId}`, 30, 60 * 60);
    const sender = await this.db.withTenant(orgId, async (tx) => {
      const found = await tx.sender.findUnique({
        where: { id: dto.senderId },
        include: { domain: true },
      });
      if (!found) throw notFound('Sender');
      if (!found.domain.verifiedAt) {
        throw new AppError('sender_not_allowed', 'The sender domain is not verified');
      }
      await this.find(tx, providerId);
      await this.record(tx, actor, 'provider.test_email', orgId, providerId, { to: dto.to });
      return found;
    });
    return this.attempt(orgId, providerId, async (provider) => {
      const { providerMessageId } = await provider.send({
        messageId: `${randomUUID()}@${sender.domain.name}`,
        idempotencyKey: randomUUID(),
        from: { email: sender.email, ...(sender.displayName && { name: sender.displayName }) },
        to: [dto.to],
        cc: [],
        bcc: [],
        replyTo: [],
        subject: 'Postrota test e-postası',
        text: 'Bu e-posta Postrota sağlayıcı testi için gönderildi. Ulaştıysa sağlayıcı çalışıyor.',
        html: '<p>Bu e-posta Postrota sağlayıcı testi için gönderildi.</p><p>Ulaştıysa sağlayıcı çalışıyor.</p>',
        headers: {},
      });
      return { status: 'accepted' as const, providerMessageId };
    });
  }

  /** A provider's refusal is the answer the user asked for, not a failure of this API. */
  private async attempt<T>(
    orgId: string,
    providerId: string,
    use: (provider: EmailProvider) => Promise<T>,
  ) {
    const stored = await this.db.withTenant(orgId, (tx) =>
      tx.provider.findUnique({ where: { id: providerId }, include: { credential: true } }),
    );
    if (!stored) throw notFound('Provider');
    try {
      return await use(this.open(stored));
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      const { category, code, message } = error;
      return { status: 'failed' as const, error: { category, code, message } };
    }
  }

  private async show(tx: Tx, id: string) {
    return (await present(tx, [await this.find(tx, id)]))[0]!;
  }

  private async find(tx: Tx, id: string): Promise<Row> {
    const provider = await tx.provider.findUnique({ where: { id }, select: PROVIDER });
    if (!provider) throw notFound('Provider');
    return provider;
  }

  private async storeCredentials(
    tx: Tx,
    organizationId: string,
    providerId: string,
    value: object,
  ) {
    const encrypted = this.keyring.encrypt(value, credentialContext(providerId));
    await tx.providerCredential.upsert({
      where: { providerId },
      create: { providerId, organizationId, ...encrypted },
      update: encrypted,
    });
  }

  private record(
    tx: Tx,
    actor: Actor,
    action: string,
    organizationId: string,
    targetId: string,
    data: Prisma.InputJsonObject,
  ) {
    return this.audit.record(tx, actor, {
      action,
      organizationId,
      targetType: 'provider',
      targetId,
      data,
    });
  }
}

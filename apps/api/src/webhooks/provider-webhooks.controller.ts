import { Controller, HttpCode, Inject, Logger, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Database, Prisma } from '@postrota/database';
import {
  InvalidWebhookError,
  providerDefinition,
  webhookSecretContext,
  type ProviderEvent,
} from '@postrota/email-providers';
import { AppError, Keyring, notFound } from '@postrota/shared';
import type { Request } from 'express';
import { Unlimited } from '../access/access.js';
import { UuidParam } from '../common/validation.js';
import { CONFIG, type Config } from '../config.js';
import { DATABASE } from '../infra/infra.module.js';
import { RateLimiter } from '../infra/rate-limiter.js';

const isDate = (value: string) => !Number.isNaN(Date.parse(value));

/** Receives delivery reports. Only checks and stores them; the worker applies them to emails. */
@ApiTags('Provider webhooks')
@Controller('webhooks/providers')
export class ProviderWebhooksController {
  private readonly logger = new Logger(ProviderWebhooksController.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
    private readonly keyring: Keyring,
    private readonly limiter: RateLimiter,
  ) {}

  @Unlimited()
  @Post(':providerId')
  @HttpCode(200)
  async receive(@UuidParam('providerId') providerId: string, @Req() request: Request) {
    // One provider sends for all its customers from a few addresses, in bursts.
    const perMinute = this.config.RATE_LIMIT_PER_MINUTE * 10;
    await this.limiter.consume(`provider-webhook:${request.ip}`, perMinute, 60);
    const provider = await this.db.withSystem((tx) =>
      tx.provider.findUnique({ where: { id: providerId }, include: { credential: true } }),
    );
    const webhook = provider && providerDefinition(provider.type).webhook;
    const { webhookKeyVersion: keyVersion, webhookCiphertext } = provider?.credential ?? {};
    if (!webhook || !keyVersion || !webhookCiphertext) throw notFound('Webhook');

    const secret = this.keyring.decrypt(
      { keyVersion, ciphertext: webhookCiphertext },
      webhookSecretContext(providerId),
    ) as string;
    const events = await this.parse(request, (input) => webhook.receive(input, secret));
    await this.db.withTenant(provider.organizationId, (tx) =>
      tx.outboxEvent.createMany({
        data: events.map((event) => ({
          organizationId: provider.organizationId,
          type: 'provider.event',
          aggregateId: providerId,
          payload: event as unknown as Prisma.InputJsonObject,
        })),
      }),
    );
    return { received: events.length };
  }

  private async parse(
    request: Request,
    receive: (input: {
      headers: Record<string, string | undefined>;
      body: string;
    }) => ProviderEvent[] | Promise<ProviderEvent[]>,
  ): Promise<ProviderEvent[]> {
    const headers = Object.fromEntries(
      Object.entries(request.headers).filter(([, value]) => typeof value === 'string'),
    ) as Record<string, string>;
    try {
      const body = typeof request.body === 'string' ? request.body : '';
      const events = await receive({ headers, body });
      return events.filter(({ occurredAt }) => isDate(occurredAt));
    } catch (error) {
      if (error instanceof InvalidWebhookError) {
        // Some senders show the password of basic authentication only after being asked for it.
        request.res?.setHeader('WWW-Authenticate', 'Basic realm="Postrota"');
        throw new AppError('unauthenticated', error.message);
      }
      // Never the body: it contains recipients.
      this.logger.warn({ reason: (error as Error).name, path: request.path }, 'Unreadable webhook');
      throw new AppError('validation_failed', 'The request could not be read');
    }
  }
}

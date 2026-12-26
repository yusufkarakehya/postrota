import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { EmailEventType, type Database, type Tx } from '@postrota/database';
import {
  AppError,
  generateWebhookSecret,
  Keyring,
  notFound,
  webhookContext,
} from '@postrota/shared';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { CurrentActor, RequirePermission } from '../access/access.js';
import { PageQuery, pageArgs, toPage } from '../common/pagination.js';
import { Optional, UuidParam } from '../common/validation.js';
import { CONFIG, type Config } from '../config.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import { lockActiveProject } from '../projects/projects.service.js';

export const WEBHOOK_EVENTS = Object.values(EmailEventType).map((type) => `email.${type}` as const);

const WEBHOOK = {
  id: true,
  url: true,
  events: true,
  enabled: true,
  createdAt: true,
  updatedAt: true,
  project: { select: { id: true, name: true } },
} as const;
const MAX_PER_PROJECT = 10;

export class WebhooksQuery extends PageQuery {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  projectId?: string;
}

export class UpdateWebhookDto {
  @ApiPropertyOptional({ example: 'https://example.com/webhooks/postrota' })
  @Optional()
  @IsString()
  @MaxLength(2000)
  url?: string;

  @ApiPropertyOptional({ enum: WEBHOOK_EVENTS, isArray: true })
  @Optional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(WEBHOOK_EVENTS, { each: true })
  events?: string[];

  @ApiPropertyOptional()
  @Optional()
  @IsBoolean()
  enabled?: boolean;
}

export class CreateWebhookDto extends UpdateWebhookDto {
  @ApiProperty()
  @IsUUID()
  projectId!: string;

  @ApiProperty({ example: 'https://example.com/webhooks/postrota' })
  @IsString()
  @MaxLength(2000)
  declare url: string;

  @ApiProperty({ enum: WEBHOOK_EVENTS, isArray: true })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(WEBHOOK_EVENTS, { each: true })
  declare events: string[];
}

@Injectable()
export class WebhooksService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
    private readonly keyring: Keyring,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, query: WebhooksQuery) {
    const { where, ...args } = pageArgs(query);
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.webhook.findMany({
        ...args,
        where: { ...where, ...(query.projectId && { projectId: query.projectId }) },
        select: WEBHOOK,
      }),
    );
    return toPage(rows, query);
  }

  /** The secret is shown only here and after `rotateSecret`. */
  create(orgId: string, dto: CreateWebhookDto, actor: Actor) {
    this.checkUrl(dto.url);
    const id = randomUUID();
    const secret = generateWebhookSecret();
    return this.db.withTenant(orgId, async (tx) => {
      await lockActiveProject(tx, dto.projectId);
      const count = await tx.webhook.count({ where: { projectId: dto.projectId } });
      if (count >= MAX_PER_PROJECT) {
        throw new AppError('conflict', `A project can have at most ${MAX_PER_PROJECT} webhooks`);
      }
      const webhook = await tx.webhook.create({
        data: { ...dto, id, organizationId: orgId, ...this.seal(id, secret) },
        select: WEBHOOK,
      });
      await this.record(tx, actor, 'webhook.created', orgId, id);
      return { ...webhook, secret };
    });
  }

  update(orgId: string, id: string, dto: UpdateWebhookDto, actor: Actor) {
    if (dto.url !== undefined) this.checkUrl(dto.url);
    return this.db.withTenant(orgId, async (tx) => {
      await this.find(tx, id);
      const webhook = await tx.webhook.update({ where: { id }, data: dto, select: WEBHOOK });
      await this.record(tx, actor, 'webhook.updated', orgId, id);
      return webhook;
    });
  }

  rotateSecret(orgId: string, id: string, actor: Actor) {
    const secret = generateWebhookSecret();
    return this.db.withTenant(orgId, async (tx) => {
      await this.find(tx, id);
      await tx.webhook.update({ where: { id }, data: this.seal(id, secret) });
      await this.record(tx, actor, 'webhook.secret_rotated', orgId, id);
      return { secret };
    });
  }

  remove(orgId: string, id: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      await this.find(tx, id);
      await tx.webhook.delete({ where: { id } });
      await this.record(tx, actor, 'webhook.deleted', orgId, id);
    });
  }

  async listDeliveries(orgId: string, webhookId: string, page: PageQuery) {
    const { where, ...args } = pageArgs(page);
    const rows = await this.db.withTenant(orgId, async (tx) => {
      await this.find(tx, webhookId);
      return tx.webhookDelivery.findMany({
        ...args,
        where: { ...where, webhookId },
        omit: { organizationId: true, webhookId: true },
      });
    });
    return toPage(rows, page);
  }

  /** Queues a made-up event, so the receiver can be tried before a real email is sent. */
  test(orgId: string, webhookId: string) {
    return this.db.withTenant(orgId, async (tx) => {
      await this.find(tx, webhookId);
      return tx.webhookDelivery.create({
        data: {
          organizationId: orgId,
          webhookId,
          eventId: randomUUID(),
          payload: { type: 'webhook.test', createdAt: new Date().toISOString(), data: {} },
          nextAttemptAt: new Date(),
        },
        select: { id: true, status: true },
      });
    });
  }

  redeliver(orgId: string, webhookId: string, deliveryId: string) {
    return this.db.withTenant(orgId, async (tx) => {
      const { count } = await tx.webhookDelivery.updateMany({
        where: { id: deliveryId, webhookId, status: { not: 'pending' } },
        data: { status: 'pending', attemptCount: 0, nextAttemptAt: new Date() },
      });
      if (count === 0) throw notFound('Finished delivery');
      return { id: deliveryId, status: 'pending' as const };
    });
  }

  /** The worker checks the address again before every delivery, because DNS can change. */
  private checkUrl(value: string) {
    const url = URL.canParse(value) ? new URL(value) : null;
    const allowed = this.config.ALLOW_PRIVATE_WEBHOOKS ? ['https:', 'http:'] : ['https:'];
    if (!url || !allowed.includes(url.protocol) || url.username || url.password) {
      throw new AppError('validation_failed', 'url must be an https address without a password');
    }
  }

  private seal(id: string, secret: string) {
    const { keyVersion, ciphertext } = this.keyring.encrypt(secret, webhookContext(id));
    return { secretKeyVersion: keyVersion, secretCiphertext: ciphertext };
  }

  private async find(tx: Tx, id: string) {
    const webhook = await tx.webhook.findUnique({ where: { id }, select: { id: true } });
    if (!webhook) throw notFound('Webhook');
  }

  private record(tx: Tx, actor: Actor, action: string, organizationId: string, targetId: string) {
    return this.audit.record(tx, actor, {
      action,
      organizationId,
      targetType: 'webhook',
      targetId,
    });
  }
}

@ApiTags('Webhooks')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs/:orgId/webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @RequirePermission('webhooks:read')
  @Get()
  list(@UuidParam('orgId') orgId: string, @Query() query: WebhooksQuery) {
    return this.webhooks.list(orgId, query);
  }

  @RequirePermission('webhooks:manage')
  @Post()
  create(
    @UuidParam('orgId') orgId: string,
    @Body() dto: CreateWebhookDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.webhooks.create(orgId, dto, actor);
  }

  @RequirePermission('webhooks:manage')
  @Patch(':webhookId')
  update(
    @UuidParam('orgId') orgId: string,
    @UuidParam('webhookId') webhookId: string,
    @Body() dto: UpdateWebhookDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.webhooks.update(orgId, webhookId, dto, actor);
  }

  @RequirePermission('webhooks:manage')
  @Delete(':webhookId')
  @HttpCode(204)
  remove(
    @UuidParam('orgId') orgId: string,
    @UuidParam('webhookId') webhookId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.webhooks.remove(orgId, webhookId, actor);
  }

  @RequirePermission('webhooks:manage')
  @Post(':webhookId/rotate-secret')
  @HttpCode(200)
  rotateSecret(
    @UuidParam('orgId') orgId: string,
    @UuidParam('webhookId') webhookId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.webhooks.rotateSecret(orgId, webhookId, actor);
  }

  @RequirePermission('webhooks:manage')
  @Post(':webhookId/test')
  @HttpCode(202)
  test(@UuidParam('orgId') orgId: string, @UuidParam('webhookId') webhookId: string) {
    return this.webhooks.test(orgId, webhookId);
  }

  @RequirePermission('webhooks:read')
  @Get(':webhookId/deliveries')
  listDeliveries(
    @UuidParam('orgId') orgId: string,
    @UuidParam('webhookId') webhookId: string,
    @Query() page: PageQuery,
  ) {
    return this.webhooks.listDeliveries(orgId, webhookId, page);
  }

  @RequirePermission('webhooks:manage')
  @Post(':webhookId/deliveries/:deliveryId/redeliver')
  @HttpCode(202)
  redeliver(
    @UuidParam('orgId') orgId: string,
    @UuidParam('webhookId') webhookId: string,
    @UuidParam('deliveryId') deliveryId: string,
  ) {
    return this.webhooks.redeliver(orgId, webhookId, deliveryId);
  }
}

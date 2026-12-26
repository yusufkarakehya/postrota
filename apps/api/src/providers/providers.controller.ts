import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentActor, RequirePermission } from '../access/access.js';
import { PageQuery } from '../common/pagination.js';
import { UuidParam } from '../common/validation.js';
import type { Actor } from '../infra/audit.service.js';
import {
  CorrectUsageDto,
  CreateProviderDto,
  QuotaDto,
  TestEmailDto,
  UpdateProviderDto,
  WebhookSecretDto,
} from './providers.dto.js';
import { ProvidersService } from './providers.service.js';

@ApiTags('Providers')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs/:orgId/providers')
export class ProvidersController {
  constructor(private readonly providers: ProvidersService) {}

  @RequirePermission('providers:read')
  @Get()
  list(@UuidParam('orgId') orgId: string, @Query() page: PageQuery) {
    return this.providers.list(orgId, page);
  }

  @RequirePermission('providers:manage')
  @Post()
  create(
    @UuidParam('orgId') orgId: string,
    @Body() dto: CreateProviderDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.providers.create(orgId, dto, actor);
  }

  @RequirePermission('providers:read')
  @Get('types')
  types() {
    return this.providers.types();
  }

  @RequirePermission('providers:read')
  @Get(':providerId')
  get(@UuidParam('orgId') orgId: string, @UuidParam('providerId') providerId: string) {
    return this.providers.get(orgId, providerId);
  }

  @RequirePermission('providers:manage')
  @Patch(':providerId')
  update(
    @UuidParam('orgId') orgId: string,
    @UuidParam('providerId') providerId: string,
    @Body() dto: UpdateProviderDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.providers.update(orgId, providerId, dto, actor);
  }

  @RequirePermission('providers:manage')
  @Delete(':providerId')
  @HttpCode(204)
  remove(
    @UuidParam('orgId') orgId: string,
    @UuidParam('providerId') providerId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.providers.remove(orgId, providerId, actor);
  }

  @RequirePermission('providers:manage')
  @Post(':providerId/verify')
  @HttpCode(200)
  verify(@UuidParam('orgId') orgId: string, @UuidParam('providerId') providerId: string) {
    return this.providers.verify(orgId, providerId);
  }

  @RequirePermission('providers:manage')
  @Put(':providerId/quota')
  setQuota(
    @UuidParam('orgId') orgId: string,
    @UuidParam('providerId') providerId: string,
    @Body() dto: QuotaDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.providers.setQuota(orgId, providerId, dto, actor);
  }

  @RequirePermission('providers:manage')
  @Post(':providerId/usage')
  @HttpCode(200)
  correctUsage(
    @UuidParam('orgId') orgId: string,
    @UuidParam('providerId') providerId: string,
    @Body() dto: CorrectUsageDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.providers.correctUsage(orgId, providerId, dto, actor);
  }

  @RequirePermission('providers:manage')
  @Post(':providerId/remote-quota')
  @HttpCode(200)
  remoteQuota(@UuidParam('orgId') orgId: string, @UuidParam('providerId') providerId: string) {
    return this.providers.remoteQuota(orgId, providerId);
  }

  @RequirePermission('providers:manage')
  @Post(':providerId/reset-circuit')
  @HttpCode(200)
  resetCircuit(
    @UuidParam('orgId') orgId: string,
    @UuidParam('providerId') providerId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.providers.resetCircuit(orgId, providerId, actor);
  }

  @RequirePermission('providers:manage')
  @Post(':providerId/webhook-secret')
  @HttpCode(200)
  setWebhookSecret(
    @UuidParam('orgId') orgId: string,
    @UuidParam('providerId') providerId: string,
    @Body() { secret }: WebhookSecretDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.providers.setWebhookSecret(orgId, providerId, secret, actor);
  }

  /** Sends one real email through this provider, bypassing the queue. */
  @RequirePermission('providers:manage')
  @Post(':providerId/test-email')
  @HttpCode(200)
  testEmail(
    @UuidParam('orgId') orgId: string,
    @UuidParam('providerId') providerId: string,
    @Body() dto: TestEmailDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.providers.sendTestEmail(orgId, providerId, dto, actor);
  }
}

import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentActor, RequirePermission } from '../access/access.js';
import { PageQuery } from '../common/pagination.js';
import { UuidParam } from '../common/validation.js';
import type { Actor } from '../infra/audit.service.js';
import {
  CreateDomainDto,
  CreateSenderDto,
  DomainProvidersDto,
  UpdateDomainDto,
  UpdateSenderDto,
} from './domains.dto.js';
import { DomainsService } from './domains.service.js';

@ApiTags('Domains')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs/:orgId')
export class DomainsController {
  constructor(private readonly domains: DomainsService) {}

  @RequirePermission('domains:read')
  @Get('domains')
  list(@UuidParam('orgId') orgId: string, @Query() page: PageQuery) {
    return this.domains.list(orgId, page);
  }

  @RequirePermission('domains:manage')
  @Post('domains')
  create(
    @UuidParam('orgId') orgId: string,
    @Body() { name }: CreateDomainDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.domains.create(orgId, name, actor);
  }

  @RequirePermission('domains:manage')
  @Post('domains/:domainId/verify')
  @HttpCode(200)
  verify(
    @UuidParam('orgId') orgId: string,
    @UuidParam('domainId') domainId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.domains.verify(orgId, domainId, actor);
  }

  @RequirePermission('domains:read')
  @Get('domains/:domainId')
  get(@UuidParam('orgId') orgId: string, @UuidParam('domainId') domainId: string) {
    return this.domains.get(orgId, domainId);
  }

  @RequirePermission('domains:manage')
  @Patch('domains/:domainId')
  update(
    @UuidParam('orgId') orgId: string,
    @UuidParam('domainId') domainId: string,
    @Body() { dkimSelectors }: UpdateDomainDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.domains.setSelectors(orgId, domainId, dkimSelectors, actor);
  }

  /** Reads SPF, DKIM, DMARC and MX, and asks the providers which records they expect. */
  @RequirePermission('domains:manage')
  @Post('domains/:domainId/check')
  @HttpCode(200)
  check(@UuidParam('orgId') orgId: string, @UuidParam('domainId') domainId: string) {
    return this.domains.check(orgId, domainId);
  }

  @RequirePermission('domains:manage')
  @Put('domains/:domainId/providers')
  setProviders(
    @UuidParam('orgId') orgId: string,
    @UuidParam('domainId') domainId: string,
    @Body() { ids }: DomainProvidersDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.domains.setProviders(orgId, domainId, ids, actor);
  }

  @RequirePermission('domains:manage')
  @Delete('domains/:domainId')
  @HttpCode(204)
  remove(
    @UuidParam('orgId') orgId: string,
    @UuidParam('domainId') domainId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.domains.remove(orgId, domainId, actor);
  }

  @RequirePermission('domains:read')
  @Get('senders')
  listSenders(@UuidParam('orgId') orgId: string, @Query() page: PageQuery) {
    return this.domains.listSenders(orgId, page);
  }

  @RequirePermission('domains:manage')
  @Post('senders')
  createSender(
    @UuidParam('orgId') orgId: string,
    @Body() dto: CreateSenderDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.domains.createSender(orgId, dto, actor);
  }

  @RequirePermission('domains:manage')
  @Patch('senders/:senderId')
  updateSender(
    @UuidParam('orgId') orgId: string,
    @UuidParam('senderId') senderId: string,
    @Body() dto: UpdateSenderDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.domains.updateSender(orgId, senderId, dto, actor);
  }

  @RequirePermission('domains:manage')
  @Delete('senders/:senderId')
  @HttpCode(204)
  removeSender(
    @UuidParam('orgId') orgId: string,
    @UuidParam('senderId') senderId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.domains.removeSender(orgId, senderId, actor);
  }
}

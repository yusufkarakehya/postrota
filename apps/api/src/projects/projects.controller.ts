import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentActor, RequirePermission } from '../access/access.js';
import { PageQuery } from '../common/pagination.js';
import { UuidParam } from '../common/validation.js';
import type { Actor } from '../infra/audit.service.js';
import { ApiKeysService } from './api-keys.service.js';
import {
  AssignDto,
  CreateApiKeyDto,
  CreateProjectDto,
  RotateApiKeyDto,
  UpdateProjectDto,
} from './projects.dto.js';
import { ProjectsService } from './projects.service.js';

@ApiTags('Projects')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs/:orgId/projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly apiKeys: ApiKeysService,
  ) {}

  @RequirePermission('projects:read')
  @Get()
  list(@UuidParam('orgId') orgId: string, @Query() page: PageQuery) {
    return this.projects.list(orgId, page);
  }

  @RequirePermission('projects:manage')
  @Post()
  create(
    @UuidParam('orgId') orgId: string,
    @Body() dto: CreateProjectDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.projects.create(orgId, dto, actor);
  }

  @RequirePermission('projects:read')
  @Get(':projectId')
  get(@UuidParam('orgId') orgId: string, @UuidParam('projectId') projectId: string) {
    return this.projects.get(orgId, projectId);
  }

  @RequirePermission('projects:manage')
  @Patch(':projectId')
  update(
    @UuidParam('orgId') orgId: string,
    @UuidParam('projectId') projectId: string,
    @Body() dto: UpdateProjectDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.projects.update(orgId, projectId, dto, actor);
  }

  @RequirePermission('projects:manage')
  @Delete(':projectId')
  @HttpCode(204)
  archive(
    @UuidParam('orgId') orgId: string,
    @UuidParam('projectId') projectId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.projects.archive(orgId, projectId, actor);
  }

  @RequirePermission('projects:manage')
  @Put(':projectId/providers')
  @HttpCode(204)
  assignProviders(
    @UuidParam('orgId') orgId: string,
    @UuidParam('projectId') projectId: string,
    @Body() { ids }: AssignDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.projects.assignProviders(orgId, projectId, ids, actor);
  }

  @RequirePermission('projects:manage')
  @Put(':projectId/senders')
  @HttpCode(204)
  assignSenders(
    @UuidParam('orgId') orgId: string,
    @UuidParam('projectId') projectId: string,
    @Body() { ids }: AssignDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.projects.assignSenders(orgId, projectId, ids, actor);
  }

  @RequirePermission('api_keys:read')
  @Get(':projectId/api-keys')
  listKeys(
    @UuidParam('orgId') orgId: string,
    @UuidParam('projectId') projectId: string,
    @Query() page: PageQuery,
  ) {
    return this.apiKeys.list(orgId, projectId, page);
  }

  @RequirePermission('api_keys:manage')
  @Post(':projectId/api-keys')
  createKey(
    @UuidParam('orgId') orgId: string,
    @UuidParam('projectId') projectId: string,
    @Body() dto: CreateApiKeyDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.apiKeys.create(orgId, projectId, dto, actor);
  }

  @RequirePermission('api_keys:manage')
  @Post(':projectId/api-keys/:keyId/rotate')
  rotateKey(
    @UuidParam('orgId') orgId: string,
    @UuidParam('projectId') projectId: string,
    @UuidParam('keyId') keyId: string,
    @Body() { graceSeconds }: RotateApiKeyDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.apiKeys.rotate(orgId, projectId, keyId, graceSeconds, actor);
  }

  @RequirePermission('api_keys:manage')
  @Delete(':projectId/api-keys/:keyId')
  @HttpCode(204)
  revokeKey(
    @UuidParam('orgId') orgId: string,
    @UuidParam('projectId') projectId: string,
    @UuidParam('keyId') keyId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.apiKeys.revoke(orgId, projectId, keyId, actor);
  }
}

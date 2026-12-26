import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentActor, CurrentUser, RequirePermission, type UserAuth } from '../access/access.js';
import { PageQuery } from '../common/pagination.js';
import { UuidParam } from '../common/validation.js';
import type { Actor } from '../infra/audit.service.js';
import { CreateInvitationDto, OrganizationDto, UpdateMemberDto } from './organizations.dto.js';
import { OrganizationsService } from './organizations.service.js';

@ApiTags('Organizations')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs')
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Get()
  list(@CurrentUser() { user }: UserAuth, @Query() page: PageQuery) {
    return this.organizations.list(user, page);
  }

  @Post()
  create(
    @CurrentUser() { user }: UserAuth,
    @Body() { name }: OrganizationDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.organizations.create(user, name, actor);
  }

  @RequirePermission('organization:read')
  @Get(':orgId')
  get(@UuidParam('orgId') orgId: string) {
    return this.organizations.get(orgId);
  }

  @RequirePermission('organization:update')
  @Patch(':orgId')
  update(
    @UuidParam('orgId') orgId: string,
    @Body() { name }: OrganizationDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.organizations.update(orgId, name, actor);
  }

  @RequirePermission('members:read')
  @Get(':orgId/members')
  listMembers(@UuidParam('orgId') orgId: string, @Query() page: PageQuery) {
    return this.organizations.listMembers(orgId, page);
  }

  @RequirePermission('members:manage')
  @Patch(':orgId/members/:memberId')
  updateMember(
    @UuidParam('orgId') orgId: string,
    @UuidParam('memberId') memberId: string,
    @Body() { role }: UpdateMemberDto,
    @CurrentUser() auth: UserAuth,
    @CurrentActor() actor: Actor,
  ) {
    return this.organizations.updateMember(orgId, memberId, role, auth, actor);
  }

  @RequirePermission('members:manage')
  @Delete(':orgId/members/:memberId')
  @HttpCode(204)
  removeMember(
    @UuidParam('orgId') orgId: string,
    @UuidParam('memberId') memberId: string,
    @CurrentUser() auth: UserAuth,
    @CurrentActor() actor: Actor,
  ) {
    return this.organizations.removeMember(orgId, memberId, auth, actor);
  }

  @RequirePermission('members:read')
  @Get(':orgId/invitations')
  listInvitations(@UuidParam('orgId') orgId: string, @Query() page: PageQuery) {
    return this.organizations.listInvitations(orgId, page);
  }

  @RequirePermission('members:manage')
  @Post(':orgId/invitations')
  invite(
    @UuidParam('orgId') orgId: string,
    @Body() dto: CreateInvitationDto,
    @CurrentUser() auth: UserAuth,
    @CurrentActor() actor: Actor,
  ) {
    return this.organizations.invite(orgId, dto, auth, actor);
  }

  @RequirePermission('members:manage')
  @Delete(':orgId/invitations/:invitationId')
  @HttpCode(204)
  revokeInvitation(
    @UuidParam('orgId') orgId: string,
    @UuidParam('invitationId') invitationId: string,
    @CurrentUser() auth: UserAuth,
    @CurrentActor() actor: Actor,
  ) {
    return this.organizations.revokeInvitation(orgId, invitationId, auth, actor);
  }

  @RequirePermission('audit_logs:read')
  @Get(':orgId/audit-logs')
  listAuditLogs(@UuidParam('orgId') orgId: string, @Query() page: PageQuery) {
    return this.organizations.listAuditLogs(orgId, page);
  }
}

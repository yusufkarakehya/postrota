import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { RoutingStrategy, type Database, type Tx } from '@postrota/database';
import { AppError, notFound } from '@postrota/shared';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CurrentActor, RequirePermission } from '../access/access.js';
import { PageQuery, pageArgs, toPage } from '../common/pagination.js';
import { Optional, UuidParam } from '../common/validation.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';

const RULE = {
  id: true,
  strategy: true,
  enabled: true,
  createdAt: true,
  project: { select: { id: true, name: true } },
  domain: { select: { id: true, name: true } },
  providers: {
    orderBy: { priority: 'asc' as const },
    select: {
      priority: true,
      weight: true,
      provider: { select: { id: true, name: true, type: true } },
    },
  },
} as const;

class RuleProviderDto {
  @ApiProperty()
  @IsUUID()
  id!: string;

  @ApiPropertyOptional({ default: 1 })
  @Optional()
  @IsInt()
  @Min(1)
  @Max(1000)
  weight?: number;
}

export class RoutingRuleDto {
  @ApiPropertyOptional({ description: 'Every project when it is missing' })
  @Optional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({ description: 'Every domain when it is missing' })
  @Optional()
  @IsUUID()
  domainId?: string;

  @ApiProperty({ enum: RoutingStrategy })
  @IsIn(Object.values(RoutingStrategy))
  strategy!: RoutingStrategy;

  @ApiPropertyOptional({ default: true })
  @Optional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({
    type: RuleProviderDto,
    isArray: true,
    description: 'In order of priority. An empty list uses every provider of the project.',
  })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => RuleProviderDto)
  providers!: RuleProviderDto[];
}

@Injectable()
export class RoutingRulesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, page: PageQuery) {
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.routingRule.findMany({ ...pageArgs(page), select: RULE }),
    );
    return toPage(rows, page);
  }

  create(orgId: string, dto: RoutingRuleDto, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const data = await this.check(tx, orgId, dto, null);
      const { id } = await tx.routingRule.create({ data: { ...data, organizationId: orgId } });
      await this.setProviders(tx, orgId, id, dto);
      await this.record(tx, actor, 'routing_rule.created', orgId, id);
      return tx.routingRule.findUniqueOrThrow({ where: { id }, select: RULE });
    });
  }

  replace(orgId: string, id: string, dto: RoutingRuleDto, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const data = await this.check(tx, orgId, dto, id);
      const { count } = await tx.routingRule.updateMany({ where: { id }, data });
      if (count === 0) throw notFound('Routing rule');
      await tx.routingRuleProvider.deleteMany({ where: { ruleId: id } });
      await this.setProviders(tx, orgId, id, dto);
      await this.record(tx, actor, 'routing_rule.updated', orgId, id);
      return tx.routingRule.findUniqueOrThrow({ where: { id }, select: RULE });
    });
  }

  remove(orgId: string, id: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      const { count } = await tx.routingRule.deleteMany({ where: { id } });
      if (count === 0) throw notFound('Routing rule');
      await this.record(tx, actor, 'routing_rule.deleted', orgId, id);
    });
  }

  private async check(tx: Tx, orgId: string, dto: RoutingRuleDto, id: string | null) {
    // Serializes rule changes, so the same scope never gets two rules.
    await tx.$queryRaw`SELECT 1 FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
    const { projectId = null, domainId = null, strategy, enabled = true, providers } = dto;
    if (projectId && !(await tx.project.findUnique({ where: { id: projectId } }))) {
      throw notFound('Project');
    }
    if (domainId && !(await tx.domain.findUnique({ where: { id: domainId } }))) {
      throw notFound('Domain');
    }
    const ids = [...new Set(providers.map((provider) => provider.id))];
    if (
      ids.length !== providers.length ||
      (await tx.provider.count({ where: { id: { in: ids } } })) !== ids.length
    ) {
      throw notFound('Provider');
    }
    const same = await tx.routingRule.findFirst({
      where: { projectId, domainId, ...(id && { id: { not: id } }) },
    });
    if (same) throw new AppError('conflict', 'There is already a rule for this project and domain');
    return { projectId, domainId, strategy, enabled };
  }

  private async setProviders(tx: Tx, organizationId: string, ruleId: string, dto: RoutingRuleDto) {
    await tx.routingRuleProvider.createMany({
      data: dto.providers.map(({ id: providerId, weight = 1 }, priority) => ({
        organizationId,
        ruleId,
        providerId,
        priority,
        weight,
      })),
    });
  }

  private record(tx: Tx, actor: Actor, action: string, organizationId: string, targetId: string) {
    const targetType = 'routing_rule';
    return this.audit.record(tx, actor, { action, organizationId, targetType, targetId });
  }
}

@ApiTags('Routing')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs/:orgId/routing-rules')
export class RoutingRulesController {
  constructor(private readonly rules: RoutingRulesService) {}

  @RequirePermission('providers:read')
  @Get()
  list(@UuidParam('orgId') orgId: string, @Query() page: PageQuery) {
    return this.rules.list(orgId, page);
  }

  @RequirePermission('providers:manage')
  @Post()
  create(
    @UuidParam('orgId') orgId: string,
    @Body() dto: RoutingRuleDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.rules.create(orgId, dto, actor);
  }

  @RequirePermission('providers:manage')
  @Put(':ruleId')
  replace(
    @UuidParam('orgId') orgId: string,
    @UuidParam('ruleId') ruleId: string,
    @Body() dto: RoutingRuleDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.rules.replace(orgId, ruleId, dto, actor);
  }

  @RequirePermission('providers:manage')
  @Delete(':ruleId')
  @HttpCode(204)
  remove(
    @UuidParam('orgId') orgId: string,
    @UuidParam('ruleId') ruleId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.rules.remove(orgId, ruleId, actor);
  }
}

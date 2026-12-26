import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  MessageCategory,
  SuppressionReason,
  suppressionScopeKey,
  type Database,
} from '@postrota/database';
import { AppError, notFound } from '@postrota/shared';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { CurrentActor, RequirePermission } from '../access/access.js';
import { PageQuery, pageArgs, toPage } from '../common/pagination.js';
import { Optional, Trim, UuidParam } from '../common/validation.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';

export class SuppressionsQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Part of the address' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(254)
  search?: string;

  @ApiPropertyOptional({ enum: SuppressionReason })
  @IsOptional()
  @IsIn(Object.values(SuppressionReason))
  reason?: SuppressionReason;
}

export class AddSuppressionsDto {
  @ApiProperty({ type: String, isArray: true, maxItems: 1000 })
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((item: unknown) => (typeof item === 'string' ? item.trim().toLowerCase() : item))
      : value,
  )
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(1000)
  @IsEmail(undefined, { each: true })
  emails!: string[];

  @ApiPropertyOptional({ description: 'Only for this project' })
  @Optional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({ description: 'Only for senders of this domain' })
  @Optional()
  @IsUUID()
  domainId?: string;

  @ApiPropertyOptional({ enum: MessageCategory, description: 'Both when it is missing' })
  @Optional()
  @IsIn(Object.values(MessageCategory))
  category?: MessageCategory;

  @ApiPropertyOptional()
  @Optional()
  @Trim()
  @IsString()
  @MaxLength(500)
  note?: string;
}

@Injectable()
export class SuppressionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, query: SuppressionsQuery) {
    const { where, ...args } = pageArgs(query);
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.suppressionEntry.findMany({
        ...args,
        where: {
          ...where,
          ...(query.search && { email: { contains: query.search.toLowerCase() } }),
          ...(query.reason && { reason: query.reason }),
        },
        select: {
          id: true,
          email: true,
          reason: true,
          category: true,
          note: true,
          createdAt: true,
          project: { select: { id: true, name: true } },
          domain: { select: { id: true, name: true } },
        },
      }),
    );
    return toPage(rows, query);
  }

  add(orgId: string, dto: AddSuppressionsDto, actor: Actor) {
    const { emails, projectId = null, domainId = null, category = null, note = null } = dto;
    if (projectId && domainId) {
      throw new AppError('validation_failed', 'Choose either a project or a domain');
    }
    return this.db.withTenant(orgId, async (tx) => {
      if (projectId && !(await tx.project.findUnique({ where: { id: projectId } }))) {
        throw notFound('Project');
      }
      if (domainId && !(await tx.domain.findUnique({ where: { id: domainId } }))) {
        throw notFound('Domain');
      }
      const scope = { projectId, domainId, category };
      const { count } = await tx.suppressionEntry.createMany({
        data: emails.map((email) => ({
          organizationId: orgId,
          email,
          reason: 'manual' as const,
          ...scope,
          scopeKey: suppressionScopeKey(scope),
          note,
        })),
        skipDuplicates: true,
      });
      await this.audit.record(tx, actor, {
        action: 'suppression.added',
        organizationId: orgId,
        data: { count },
      });
      return { added: count };
    });
  }

  remove(orgId: string, id: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      const entry = await tx.suppressionEntry.findUnique({ where: { id } });
      if (!entry) throw notFound('Suppression');
      await tx.suppressionEntry.delete({ where: { id } });
      await this.audit.record(tx, actor, {
        action: 'suppression.removed',
        organizationId: orgId,
        targetType: 'suppression',
        targetId: id,
        data: { email: entry.email, reason: entry.reason },
      });
    });
  }
}

@ApiTags('Suppression list')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs/:orgId/suppressions')
export class SuppressionsController {
  constructor(private readonly suppressions: SuppressionsService) {}

  @RequirePermission('suppressions:read')
  @Get()
  list(@UuidParam('orgId') orgId: string, @Query() query: SuppressionsQuery) {
    return this.suppressions.list(orgId, query);
  }

  @RequirePermission('suppressions:manage')
  @Post()
  add(
    @UuidParam('orgId') orgId: string,
    @Body() dto: AddSuppressionsDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.suppressions.add(orgId, dto, actor);
  }

  @RequirePermission('suppressions:manage')
  @Delete(':suppressionId')
  @HttpCode(204)
  remove(
    @UuidParam('orgId') orgId: string,
    @UuidParam('suppressionId') suppressionId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.suppressions.remove(orgId, suppressionId, actor);
  }
}

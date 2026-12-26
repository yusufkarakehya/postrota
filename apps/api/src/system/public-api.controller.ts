import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Database } from '@postrota/database';
import { CurrentApiKey, RequireApiKey, type ApiKeyAuth } from '../access/access.js';
import { DATABASE } from '../infra/infra.module.js';
import { PublicStatsQuery } from '../stats/stats.dto.js';
import { StatsService } from '../stats/stats.service.js';

@ApiTags('Public API')
@ApiBearerAuth('apiKey')
@Controller('v1')
export class PublicApiController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly stats: StatsService,
  ) {}

  /** Lets an application check its key without sending anything. */
  @RequireApiKey()
  @Get('project')
  project(@CurrentApiKey() { project, apiKey }: ApiKeyAuth) {
    return {
      id: project.id,
      name: project.name,
      status: project.status,
      apiKey: { name: apiKey.name, scopes: apiKey.scopes, expiresAt: apiKey.expiresAt },
    };
  }

  /** The addresses that this project may use in `from`. */
  @RequireApiKey('domains:read')
  @Get('senders')
  async senders(@CurrentApiKey() { project }: ApiKeyAuth) {
    const rows = await this.db.withTenant(project.organizationId, (tx) =>
      tx.sender.findMany({
        where: { projects: { some: { projectId: project.id } } },
        orderBy: { email: 'asc' },
        select: {
          email: true,
          displayName: true,
          enabled: true,
          domain: { select: { verifiedAt: true } },
        },
      }),
    );
    return {
      data: rows.map(({ domain, enabled, ...sender }) => ({
        ...sender,
        canSend: enabled && domain.verifiedAt !== null,
      })),
    };
  }

  /** The domains of the senders of this project. */
  @RequireApiKey('domains:read')
  @Get('domains')
  async domains(@CurrentApiKey() { project }: ApiKeyAuth) {
    const data = await this.db.withTenant(project.organizationId, (tx) =>
      tx.domain.findMany({
        where: { senders: { some: { projects: { some: { projectId: project.id } } } } },
        orderBy: { name: 'asc' },
        select: { name: true, verifiedAt: true, dnsStatus: true, dnsCheckedAt: true },
      }),
    );
    return { data };
  }

  @RequireApiKey('stats:read')
  @Get('usage')
  usage(@CurrentApiKey() { project }: ApiKeyAuth) {
    return this.stats.usage(project.organizationId, project);
  }

  @RequireApiKey('stats:read')
  @Get('statistics')
  async statistics(@CurrentApiKey() { project }: ApiKeyAuth, @Query() query: PublicStatsQuery) {
    const { from, total, totals, rates, series, failures } = await this.stats.stats(
      project.organizationId,
      { ...query, projectId: project.id },
    );
    return { from, total, totals, rates, series, failures };
  }
}

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access/access.js';
import { UuidParam } from '../common/validation.js';
import { StatsQuery, TimezoneQuery } from './stats.dto.js';
import { StatsService } from './stats.service.js';

/** Statistics may be up to one minute old. */
@ApiTags('Statistics')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs/:orgId')
export class StatsController {
  constructor(private readonly stats: StatsService) {}

  @RequirePermission('emails:read')
  @Get('overview')
  overview(@UuidParam('orgId') orgId: string, @Query() { timezone }: TimezoneQuery) {
    return this.stats.overview(orgId, timezone);
  }

  @RequirePermission('emails:read')
  @Get('stats')
  read(@UuidParam('orgId') orgId: string, @Query() query: StatsQuery) {
    return this.stats.stats(orgId, query);
  }

  @RequirePermission('emails:read')
  @Get('queues')
  queues(@UuidParam('orgId') orgId: string) {
    return this.stats.queues(orgId);
  }
}

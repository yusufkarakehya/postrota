import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsTimeZone, IsUUID, Max, Min } from 'class-validator';

export class TimezoneQuery {
  @ApiPropertyOptional({ default: 'UTC', description: 'Where a day starts' })
  @IsOptional()
  @IsTimeZone()
  timezone: string = 'UTC';
}

export class PublicStatsQuery extends TimezoneQuery {
  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 366 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(366)
  days: number = 30;
}

export class StatsQuery extends PublicStatsQuery {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  projectId?: string;
}

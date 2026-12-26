import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class PageQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 50;

  @ApiPropertyOptional({ description: 'nextCursor of the previous page' })
  @IsOptional()
  @IsUUID()
  cursor?: string;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

/** UUIDv7 ids sort by creation time, so the id itself is the cursor. */
export const pageArgs = ({ limit, cursor }: PageQuery) => ({
  take: limit + 1,
  orderBy: { id: 'desc' as const },
  ...(cursor && { where: { id: { lt: cursor } } }),
});

export function toPage<T extends { id: string }>(rows: T[], { limit }: PageQuery): Page<T> {
  const data = rows.slice(0, limit);
  return { data, nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null };
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RoutingStrategy } from '@postrota/database';
import { API_KEY_SCOPES, type ApiKeyScope } from '@postrota/shared';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Optional, Trim } from '../common/validation.js';

const EDITABLE_STATUS = ['active', 'paused'] as const;

export class CreateProjectDto {
  @ApiProperty()
  @Trim()
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiPropertyOptional()
  @Optional()
  @Trim()
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class UpdateProjectDto {
  @ApiPropertyOptional()
  @Optional()
  @Trim()
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional()
  @Optional()
  @Trim()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ enum: EDITABLE_STATUS })
  @Optional()
  @IsIn(EDITABLE_STATUS)
  status?: (typeof EDITABLE_STATUS)[number];

  @ApiPropertyOptional({ enum: RoutingStrategy })
  @Optional()
  @IsIn(Object.values(RoutingStrategy))
  routingStrategy?: RoutingStrategy;

  @ApiPropertyOptional({ nullable: true, type: String, description: 'Tried before all others' })
  @IsOptional()
  @IsUUID()
  defaultProviderId?: string | null;

  @ApiPropertyOptional({ description: 'Lets this project use providers past their free allowance' })
  @Optional()
  @IsBoolean()
  allowPaidSending?: boolean;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Recipients per UTC day' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  dailyQuota?: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Recipients per UTC month' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  monthlyQuota?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: 'Days to keep the content of sent emails. Null uses the platform default.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  bodyRetentionDays?: number | null;
}

export class AssignDto {
  @ApiProperty({ type: String, isArray: true, description: 'Replaces the current list' })
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  ids!: string[];
}

export class CreateApiKeyDto {
  @ApiProperty()
  @Trim()
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiProperty({ enum: API_KEY_SCOPES, isArray: true })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(API_KEY_SCOPES, { each: true })
  scopes!: ApiKeyScope[];

  @ApiPropertyOptional({ format: 'date-time' })
  @Optional()
  @IsISO8601({ strict: true })
  expiresAt?: string;
}

export class RotateApiKeyDto {
  @ApiPropertyOptional({ description: 'How long the old key keeps working', default: 0 })
  @Optional()
  @IsInt()
  @Min(0)
  @Max(7 * 24 * 60 * 60)
  graceSeconds: number = 0;
}

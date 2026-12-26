import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PROVIDER_TYPES, type SupportedProviderType } from '@postrota/email-providers';
import { QUOTA_PERIODS, type QuotaPeriod } from '@postrota/shared';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsTimeZone,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { NormalizeEmail, Optional, Trim } from '../common/validation.js';

export class UpdateProviderDto {
  @ApiPropertyOptional()
  @Optional()
  @Trim()
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional({ description: 'Settings of this provider type' })
  @Optional()
  @IsObject()
  config?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Write-only. Replaces all stored credentials.' })
  @Optional()
  @IsObject()
  credentials?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Lower is used first', default: 100 })
  @Optional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  priority?: number;

  @ApiPropertyOptional({ description: 'Share in the weighted strategy', default: 1 })
  @Optional()
  @IsInt()
  @Min(1)
  @Max(1000)
  weight?: number;

  @ApiPropertyOptional({ default: true })
  @Optional()
  @IsBoolean()
  enabled?: boolean;
}

export class CreateProviderDto extends UpdateProviderDto {
  @ApiProperty()
  @Trim()
  @IsString()
  @Length(1, 100)
  declare name: string;

  @ApiProperty({ enum: PROVIDER_TYPES })
  @IsIn(PROVIDER_TYPES)
  type!: SupportedProviderType;
}

export class TestEmailDto {
  @ApiProperty()
  @IsUUID()
  senderId!: string;

  @ApiProperty()
  @NormalizeEmail()
  @IsEmail()
  to!: string;
}

/** Replaces all limits. A missing or null limit is not limited by Postrota. */
export class QuotaDto {
  @ApiPropertyOptional({ nullable: true, type: Number })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  ratePerSecond: number | null = null;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Recipients per hour' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  hourlyLimit: number | null = null;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Recipients per day' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  dailyLimit: number | null = null;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Recipients per month' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  monthlyLimit: number | null = null;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Free allowance per day' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  freeDailyLimit: number | null = null;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Free allowance per month' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  freeMonthlyLimit: number | null = null;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Price of 1000 emails' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(99_999)
  costPerThousand: number | null = null;

  @ApiPropertyOptional({ nullable: true, type: Number, description: 'Highest bill per month' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(999_999_999)
  monthlySpendLimit: number | null = null;

  @ApiPropertyOptional({ default: 'UTC', example: 'Europe/Istanbul' })
  @Optional()
  @IsTimeZone()
  resetTimezone: string = 'UTC';

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 28 })
  @Optional()
  @IsInt()
  @Min(1)
  @Max(28)
  monthlyResetDay: number = 1;

  @ApiPropertyOptional({ default: false, description: 'Do not count emails that were refused' })
  @Optional()
  @IsBoolean()
  refundOnFailure: boolean = false;
}

export class CorrectUsageDto {
  @ApiProperty({ enum: QUOTA_PERIODS })
  @IsIn(QUOTA_PERIODS)
  period!: QuotaPeriod;

  @ApiProperty({ description: 'What the provider says was used in the current period' })
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  used!: number;
}

export class WebhookSecretDto {
  @ApiPropertyOptional({
    description: 'From the dashboard of the provider. Leave out when Postrota makes the secret.',
  })
  @Optional()
  @Trim()
  @IsString()
  @Length(8, 5000)
  secret?: string;
}

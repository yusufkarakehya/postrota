import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsFQDN,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { NormalizeEmail, Optional, Trim } from '../common/validation.js';

const DISPLAY_NAME = /^[^\p{Cc}<>]*$/u;

export class CreateDomainDto {
  @ApiProperty({ example: 'example.com' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase().replace(/\.$/, '') : value,
  )
  @IsFQDN()
  @MaxLength(253)
  name!: string;
}

export class DomainProvidersDto {
  @ApiProperty({
    type: String,
    isArray: true,
    description: 'Providers where this domain is verified. Only these may send for it.',
  })
  @IsArray()
  @IsUUID(undefined, { each: true })
  ids!: string[];
}

export class UpdateDomainDto {
  @ApiProperty({
    type: String,
    isArray: true,
    example: ['resend'],
    description: 'The part before "._domainkey" of the DKIM records of this domain',
  })
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @Matches(/^[a-z0-9]([a-z0-9._-]{0,98}[a-z0-9])?$/i, { each: true })
  dkimSelectors!: string[];
}

export class UpdateSenderDto {
  @ApiPropertyOptional({ description: 'Empty removes the name' })
  @Optional()
  @Trim()
  @IsString()
  @MaxLength(100)
  @Matches(DISPLAY_NAME, { message: 'displayName contains invalid characters' })
  displayName?: string;

  @ApiPropertyOptional()
  @Optional()
  @IsBoolean()
  enabled?: boolean;
}

export class CreateSenderDto {
  @ApiProperty({ example: 'noreply@example.com' })
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional()
  @Optional()
  @Trim()
  @IsString()
  @MaxLength(100)
  @Matches(DISPLAY_NAME, { message: 'displayName contains invalid characters' })
  displayName?: string;
}

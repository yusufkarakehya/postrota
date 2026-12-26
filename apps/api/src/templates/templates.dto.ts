import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { PageQuery } from '../common/pagination.js';
import { NormalizeEmail, Optional, Trim } from '../common/validation.js';
import { IsSmallJson, LOCALE, TEMPLATE_KEY } from '../emails/emails.dto.js';

const MAX_HTML = 500_000;

export class TemplatesQuery extends PageQuery {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  projectId?: string;
}

export class TemplateContentDto {
  @ApiProperty()
  @IsString()
  @Length(1, 998)
  subject!: string;

  @ApiProperty()
  @IsString()
  @Length(1, MAX_HTML)
  html!: string;

  @ApiPropertyOptional({ description: 'Made from the HTML when it is missing' })
  @Optional()
  @IsString()
  @MaxLength(MAX_HTML)
  text?: string;
}

export class DraftDto extends TemplateContentDto {
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @Optional()
  @IsObject()
  @IsSmallJson(64 * 1024)
  sampleData?: Record<string, unknown>;
}

export class PreviewDto extends TemplateContentDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  @IsSmallJson(64 * 1024)
  data!: Record<string, unknown>;
}

export class UpdateTemplateDto {
  @ApiPropertyOptional()
  @Optional()
  @Trim()
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional({ example: 'password-reset' })
  @Optional()
  @Matches(TEMPLATE_KEY)
  key?: string;

  @ApiPropertyOptional({ example: 'tr' })
  @Optional()
  @Matches(LOCALE)
  defaultLocale?: string;
}

export class CreateTemplateDto extends UpdateTemplateDto {
  @ApiProperty()
  @Trim()
  @IsString()
  @Length(1, 100)
  declare name: string;

  @ApiProperty({ example: 'password-reset' })
  @Matches(TEMPLATE_KEY)
  declare key: string;

  @ApiProperty()
  @IsUUID()
  projectId!: string;

  @ApiPropertyOptional({ description: 'Starts with drafts of a built-in template' })
  @Optional()
  @IsString()
  @MaxLength(64)
  starter?: string;
}

export class DuplicateTemplateDto {
  @ApiProperty()
  @Trim()
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiProperty()
  @Matches(TEMPLATE_KEY)
  key!: string;

  @ApiPropertyOptional({ description: 'Another project to copy to' })
  @Optional()
  @IsUUID()
  projectId?: string;
}

export class TestTemplateDto {
  @ApiProperty()
  @Matches(LOCALE)
  locale!: string;

  @ApiProperty()
  @NormalizeEmail()
  @IsEmail()
  from!: string;

  @ApiProperty()
  @NormalizeEmail()
  @IsEmail()
  to!: string;
}

/** For applications that keep their templates in their own repository. */
export class PushTemplateDto extends DraftDto {
  @ApiProperty({ example: 'password-reset' })
  @Matches(TEMPLATE_KEY)
  key!: string;

  @ApiPropertyOptional({ description: 'Needed for a new template' })
  @Optional()
  @Trim()
  @IsString()
  @Length(1, 100)
  name?: string;

  @ApiPropertyOptional({ default: 'tr' })
  @Optional()
  @Matches(LOCALE)
  locale?: string;

  @ApiPropertyOptional({ default: false })
  @Optional()
  @IsBoolean()
  publish?: boolean;
}

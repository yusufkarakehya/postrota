import { ApiProperty, ApiPropertyOptional, IntersectionType } from '@nestjs/swagger';
import { EmailStatus, MessageCategory } from '@postrota/database';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBase64,
  IsBoolean,
  IsEmail,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  registerDecorator,
  ValidateNested,
} from 'class-validator';
import { PageQuery } from '../common/pagination.js';
import { NormalizeEmail, Optional } from '../common/validation.js';

export const TEMPLATE_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const LOCALE = /^[a-z]{2}(-[A-Z]{2})?$/;
const MAX_RECIPIENTS = 50;
const PRIORITIES = ['high', 'normal', 'bulk'] as const;
const NO_CONTROL_CHARACTERS = /^\P{Cc}*$/u;

/** Headers that Postrota or the provider sets. Letting callers set them would allow spoofing. */
const RESERVED_HEADER =
  /^(from|to|cc|bcc|sender|subject|reply-to|date|message-id|return-path|received|mime-version|dkim-signature|authentication-results|content-.*|arc-.*|resent-.*)$/i;

export function isHeaderMap(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length <= 30 &&
    entries.every(
      ([name, content]) =>
        /^[A-Za-z0-9-]{1,76}$/.test(name) &&
        !RESERVED_HEADER.test(name) &&
        typeof content === 'string' &&
        content.length <= 1000 &&
        NO_CONTROL_CHARACTERS.test(content),
    )
  );
}

const IsHeaderMap = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isHeaderMap',
    target: target.constructor,
    propertyName,
    validator: {
      validate: isHeaderMap,
      defaultMessage: () => 'headers has a reserved name or an invalid value',
    },
  });

export const IsSmallJson = (maxBytes: number) => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isSmallJson',
    target: target.constructor,
    propertyName,
    validator: {
      validate: (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? '') <= maxBytes,
      defaultMessage: () => `${propertyName} must be at most ${maxBytes} bytes`,
    },
  });

const ToArray = () =>
  Transform(({ value }: { value: unknown }) => {
    const list: unknown[] = Array.isArray(value) ? value : [value];
    return list.map((item) => (typeof item === 'string' ? item.trim() : item));
  });

const Recipients = () => (target: object, propertyName: string) => {
  ApiPropertyOptional({ type: String, isArray: true, maxItems: MAX_RECIPIENTS })(
    target,
    propertyName,
  );
  Optional()(target, propertyName);
  ToArray()(target, propertyName);
  IsArray()(target, propertyName);
  ArrayMaxSize(MAX_RECIPIENTS)(target, propertyName);
  IsEmail(undefined, { each: true })(target, propertyName);
};

class TagDto {
  @ApiProperty()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/)
  name!: string;

  @ApiProperty()
  @Matches(/^[A-Za-z0-9_-]{1,256}$/)
  value!: string;
}

class TemplateDto {
  @ApiProperty()
  @Matches(TEMPLATE_KEY)
  key!: string;

  @ApiPropertyOptional({ example: 'tr' })
  @Optional()
  @Matches(LOCALE)
  locale?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @Optional()
  @IsObject()
  @IsSmallJson(64 * 1024)
  data?: Record<string, unknown>;
}

class AttachmentDto {
  @ApiProperty()
  @Length(1, 200)
  @Matches(/^[^\p{Cc}/\\]+$/u, { message: 'filename contains invalid characters' })
  filename!: string;

  @ApiProperty({ example: 'application/pdf' })
  @Matches(/^[\w.+-]{1,80}\/[\w.+-]{1,120}$/)
  contentType!: string;

  @ApiProperty({ description: 'Base64' })
  @IsBase64()
  content!: string;

  @ApiPropertyOptional({ description: 'For images shown in the HTML with <img src="cid:...">' })
  @Optional()
  @Matches(/^[A-Za-z0-9._@-]{1,100}$/)
  contentId?: string;
}

export class SendEmailDto {
  @ApiProperty({ example: 'Postrota <noreply@example.com>' })
  @IsString()
  @MaxLength(400)
  from!: string;

  @Recipients()
  @ArrayNotEmpty()
  to!: string[];

  @Recipients()
  cc?: string[];

  @Recipients()
  bcc?: string[];

  @Recipients()
  replyTo?: string[];

  @ApiPropertyOptional({ description: 'Required unless a template is used' })
  @Optional()
  @IsString()
  @Length(1, 998)
  @Matches(NO_CONTROL_CHARACTERS, { message: 'subject must be a single line' })
  subject?: string;

  @ApiPropertyOptional()
  @Optional()
  @IsString()
  html?: string;

  @ApiPropertyOptional()
  @Optional()
  @IsString()
  text?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' } })
  @Optional()
  @IsHeaderMap()
  headers?: Record<string, string>;

  @ApiPropertyOptional({ type: TagDto, isArray: true })
  @Optional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => TagDto)
  tags?: TagDto[];

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @Optional()
  @IsObject()
  @IsSmallJson(4096)
  metadata?: Record<string, unknown>;

  @ApiPropertyOptional({ enum: PRIORITIES, default: 'normal' })
  @Optional()
  @IsIn(PRIORITIES)
  priority?: (typeof PRIORITIES)[number];

  @ApiPropertyOptional({ enum: MessageCategory, default: 'transactional' })
  @Optional()
  @IsIn(Object.values(MessageCategory))
  category?: MessageCategory;

  @ApiPropertyOptional({ type: TemplateDto, description: 'Replaces subject, html and text' })
  @Optional()
  @IsObject()
  @ValidateNested()
  @Type(() => TemplateDto)
  template?: TemplateDto;

  @ApiPropertyOptional({ type: AttachmentDto, isArray: true, description: '10 MB in total' })
  @Optional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AttachmentDto)
  attachments?: AttachmentDto[];

  @ApiPropertyOptional({ format: 'date-time', description: 'At most 30 days ahead' })
  @Optional()
  @IsISO8601({ strict: true })
  scheduledAt?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Sends only through this provider' })
  @Optional()
  @IsUUID()
  providerId?: string;
}

export class BatchDto {
  @ApiProperty({ type: SendEmailDto, isArray: true, maxItems: 100 })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SendEmailDto)
  emails!: SendEmailDto[];
}

const ToList = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',').filter(Boolean) : value,
  );

export class ListEmailsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: EmailStatus })
  @IsOptional()
  @IsIn(Object.values(EmailStatus))
  status?: EmailStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @NormalizeEmail()
  @IsEmail()
  to?: string;
}

export class EmailFilters {
  @ApiPropertyOptional({ enum: EmailStatus, isArray: true, description: 'Comma separated' })
  @IsOptional()
  @ToList()
  @IsIn(Object.values(EmailStatus), { each: true })
  status?: EmailStatus[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  providerId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @NormalizeEmail()
  @IsEmail()
  from?: string;

  @ApiPropertyOptional({ description: 'Exact recipient in to, cc or bcc' })
  @IsOptional()
  @NormalizeEmail()
  @IsEmail()
  to?: string;

  @ApiPropertyOptional({ description: 'Part of the subject' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  since?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  until?: string;

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc', description: 'By creation time' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order: 'asc' | 'desc' = 'desc';
}

export class ManageEmailsQuery extends IntersectionType(PageQuery, EmailFilters) {}

export class ResolveEmailDto {
  @ApiProperty({ enum: ['accepted', 'failed'], description: 'What really happened' })
  @IsIn(['accepted', 'failed'])
  status!: 'accepted' | 'failed';
}

export class RetryEmailDto {
  @ApiPropertyOptional({ description: 'Needed when the email may already have been sent' })
  @Optional()
  @IsBoolean()
  acceptDuplicate?: boolean;
}

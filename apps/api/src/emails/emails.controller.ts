import { Body, Controller, Get, Headers, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { AppError } from '@postrota/shared';
import { CurrentApiKey, RequireApiKey, type ApiKeyAuth } from '../access/access.js';
import { UuidParam } from '../common/validation.js';
import { BatchDto, ListEmailsQuery, SendEmailDto } from './emails.dto.js';
import { EmailsService } from './emails.service.js';

function checkKey(key: string | undefined): string | null {
  if (key !== undefined && !/^[\x21-\x7e]{1,200}$/.test(key)) {
    throw new AppError('validation_failed', 'Idempotency-Key must be 1-200 printable characters');
  }
  return key ?? null;
}

@ApiTags('Public API')
@ApiBearerAuth('apiKey')
@Controller('v1/emails')
export class EmailsController {
  constructor(private readonly emails: EmailsService) {}

  /** 202 means queued, not delivered. Follow the email with GET /v1/emails/:id. */
  @RequireApiKey('emails:send')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @Post()
  @HttpCode(202)
  send(
    @CurrentApiKey() auth: ApiKeyAuth,
    @Body() dto: SendEmailDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.emails.send(auth, dto, checkKey(idempotencyKey));
  }

  /** The result at each position is `{id, status}` or `{error}` for the email at that position. */
  @RequireApiKey('emails:send')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @Post('batch')
  @HttpCode(202)
  sendBatch(
    @CurrentApiKey() auth: ApiKeyAuth,
    @Body() { emails }: BatchDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.emails.sendBatch(auth, emails, checkKey(idempotencyKey));
  }

  @RequireApiKey('emails:read')
  @Get()
  list(@CurrentApiKey() auth: ApiKeyAuth, @Query() query: ListEmailsQuery) {
    return this.emails.list(auth, query);
  }

  @RequireApiKey('emails:read')
  @Get(':id')
  get(@CurrentApiKey() auth: ApiKeyAuth, @UuidParam('id') id: string) {
    return this.emails.get(auth, id);
  }

  @RequireApiKey('emails:send')
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentApiKey() auth: ApiKeyAuth, @UuidParam('id') id: string) {
    return this.emails.cancel(auth, id);
  }
}

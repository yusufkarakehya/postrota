import { Body, Controller, Get, HttpCode, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentActor, RequirePermission } from '../access/access.js';
import { UuidParam } from '../common/validation.js';
import type { Actor } from '../infra/audit.service.js';
import { EmailFilters, ManageEmailsQuery, ResolveEmailDto, RetryEmailDto } from './emails.dto.js';
import { ManageEmailsService } from './manage-emails.service.js';

@ApiTags('Emails')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs/:orgId/emails')
export class ManageEmailsController {
  constructor(private readonly emails: ManageEmailsService) {}

  @RequirePermission('emails:read')
  @Get()
  list(@UuidParam('orgId') orgId: string, @Query() query: ManageEmailsQuery) {
    return this.emails.list(orgId, query);
  }

  /** CSV with the newest 50 000 matching emails. */
  @RequirePermission('emails:manage')
  @Get('export')
  async export(
    @UuidParam('orgId') orgId: string,
    @Query() filters: EmailFilters,
    @CurrentActor() actor: Actor,
    @Res() response: Response,
  ) {
    await this.emails.recordExport(orgId, actor);
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', 'attachment; filename="emails.csv"');
    response.setHeader('Cache-Control', 'no-store');
    try {
      for await (const chunk of this.emails.exportRows(orgId, filters)) {
        if (response.destroyed) return;
        if (!response.write(chunk)) {
          await new Promise<void>((resolve) => {
            response.once('drain', resolve);
            response.once('close', resolve);
          });
        }
      }
      response.end();
    } catch (error) {
      // The headers are gone, so a broken download is the only way left to report a failure.
      if (!response.headersSent) throw error;
      response.destroy();
    }
  }

  @RequirePermission('emails:read')
  @Get(':emailId')
  get(@UuidParam('orgId') orgId: string, @UuidParam('emailId') emailId: string) {
    return this.emails.get(orgId, emailId);
  }

  @RequirePermission('emails:manage')
  @Post(':emailId/cancel')
  @HttpCode(200)
  cancel(
    @UuidParam('orgId') orgId: string,
    @UuidParam('emailId') emailId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.emails.cancel(orgId, emailId, actor);
  }

  @RequirePermission('emails:manage')
  @Post(':emailId/retry')
  @HttpCode(200)
  retry(
    @UuidParam('orgId') orgId: string,
    @UuidParam('emailId') emailId: string,
    @Body() { acceptDuplicate = false }: RetryEmailDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.emails.retry(orgId, emailId, acceptDuplicate, actor);
  }

  /** Settles an email whose outcome the provider never confirmed. */
  @RequirePermission('emails:manage')
  @Post(':emailId/resolve')
  @HttpCode(200)
  resolve(
    @UuidParam('orgId') orgId: string,
    @UuidParam('emailId') emailId: string,
    @Body() { status }: ResolveEmailDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.emails.resolve(orgId, emailId, status, actor);
  }
}

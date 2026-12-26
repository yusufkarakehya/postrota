import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AppError } from '@postrota/shared';
import {
  CurrentActor,
  CurrentApiKey,
  RequireApiKey,
  RequirePermission,
  type ApiKeyAuth,
} from '../access/access.js';
import { UuidParam } from '../common/validation.js';
import { LOCALE } from '../emails/emails.dto.js';
import type { Actor } from '../infra/audit.service.js';
import {
  CreateTemplateDto,
  DraftDto,
  DuplicateTemplateDto,
  PreviewDto,
  PushTemplateDto,
  TemplatesQuery,
  TestTemplateDto,
  UpdateTemplateDto,
} from './templates.dto.js';
import { TemplatesService } from './templates.service.js';

const LocaleParam = () =>
  Param('locale', {
    transform(value: string) {
      if (!LOCALE.test(value)) throw new AppError('validation_failed', 'Example locale: tr');
      return value;
    },
  });

@ApiTags('Templates')
@ApiBearerAuth('user')
@Controller('manage/v1/orgs/:orgId/templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @RequirePermission('templates:read')
  @Get()
  list(@UuidParam('orgId') orgId: string, @Query() query: TemplatesQuery) {
    return this.templates.list(orgId, query);
  }

  @RequirePermission('templates:read')
  @Get('starters')
  starters() {
    return this.templates.starters();
  }

  @RequirePermission('templates:read')
  @Post('preview')
  @HttpCode(200)
  preview(@Body() dto: PreviewDto) {
    return this.templates.preview(dto);
  }

  @RequirePermission('templates:manage')
  @Post()
  create(
    @UuidParam('orgId') orgId: string,
    @Body() dto: CreateTemplateDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.templates.create(orgId, dto, actor);
  }

  @RequirePermission('templates:read')
  @Get(':templateId')
  get(@UuidParam('orgId') orgId: string, @UuidParam('templateId') templateId: string) {
    return this.templates.get(orgId, templateId);
  }

  @RequirePermission('templates:manage')
  @Patch(':templateId')
  update(
    @UuidParam('orgId') orgId: string,
    @UuidParam('templateId') templateId: string,
    @Body() dto: UpdateTemplateDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.templates.update(orgId, templateId, dto, actor);
  }

  @RequirePermission('templates:manage')
  @Delete(':templateId')
  @HttpCode(204)
  remove(
    @UuidParam('orgId') orgId: string,
    @UuidParam('templateId') templateId: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.templates.remove(orgId, templateId, actor);
  }

  @RequirePermission('templates:manage')
  @Post(':templateId/duplicate')
  duplicate(
    @UuidParam('orgId') orgId: string,
    @UuidParam('templateId') templateId: string,
    @Body() dto: DuplicateTemplateDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.templates.duplicate(orgId, templateId, dto, actor);
  }

  @RequirePermission('templates:manage')
  @Put(':templateId/drafts/:locale')
  saveDraft(
    @UuidParam('orgId') orgId: string,
    @UuidParam('templateId') templateId: string,
    @LocaleParam() locale: string,
    @Body() dto: DraftDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.templates.saveDraft(orgId, templateId, locale, dto, actor);
  }

  @RequirePermission('templates:manage')
  @Delete(':templateId/drafts/:locale')
  discardDraft(
    @UuidParam('orgId') orgId: string,
    @UuidParam('templateId') templateId: string,
    @LocaleParam() locale: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.templates.discardDraft(orgId, templateId, locale, actor);
  }

  @RequirePermission('templates:manage')
  @Post(':templateId/drafts/:locale/publish')
  @HttpCode(200)
  publish(
    @UuidParam('orgId') orgId: string,
    @UuidParam('templateId') templateId: string,
    @LocaleParam() locale: string,
    @CurrentActor() actor: Actor,
  ) {
    return this.templates.publish(orgId, templateId, locale, actor);
  }

  @RequirePermission('templates:manage')
  @Post(':templateId/test-email')
  @HttpCode(202)
  sendTest(
    @UuidParam('orgId') orgId: string,
    @UuidParam('templateId') templateId: string,
    @Body() dto: TestTemplateDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.templates.sendTest(orgId, templateId, dto, actor);
  }
}

@ApiTags('Public API')
@ApiBearerAuth('apiKey')
@Controller('v1/templates')
export class PublicTemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @RequireApiKey('templates:read')
  @Get()
  list(@CurrentApiKey() auth: ApiKeyAuth, @Query() query: TemplatesQuery) {
    return this.templates.listForProject(auth, query);
  }

  @RequireApiKey('templates:read')
  @Get(':key')
  get(@CurrentApiKey() auth: ApiKeyAuth, @Param('key') key: string) {
    return this.templates.getForProject(auth, key);
  }

  @RequireApiKey('templates:write')
  @Post()
  push(
    @CurrentApiKey() auth: ApiKeyAuth,
    @Body() dto: PushTemplateDto,
    @CurrentActor() actor: Actor,
  ) {
    return this.templates.push(auth, dto, actor);
  }
}

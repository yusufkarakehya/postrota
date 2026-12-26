import { Inject, Injectable } from '@nestjs/common';
import type { Database, EmailTemplate, Prisma, Tx } from '@postrota/database';
import { LOCALES, STARTERS, TemplateError, templateVariables } from '@postrota/email-templates';
import { AppError, notFound } from '@postrota/shared';
import type { ApiKeyAuth } from '../access/access.js';
import { pageArgs, toPage } from '../common/pagination.js';
import { EmailsService, render } from '../emails/emails.service.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import { RateLimiter } from '../infra/rate-limiter.js';
import type {
  CreateTemplateDto,
  DraftDto,
  DuplicateTemplateDto,
  PreviewDto,
  PushTemplateDto,
  TemplateContentDto,
  TemplatesQuery,
  TestTemplateDto,
  UpdateTemplateDto,
} from './templates.dto.js';

const TEMPLATE = {
  id: true,
  key: true,
  name: true,
  defaultLocale: true,
  createdAt: true,
  updatedAt: true,
  project: { select: { id: true, name: true } },
  versions: {
    orderBy: [{ locale: 'asc' }, { version: 'desc' }],
    select: { id: true, locale: true, version: true, status: true, publishedAt: true },
  },
} satisfies Prisma.EmailTemplateSelect;

const variablesOf = (content: TemplateContentDto) => {
  try {
    return templateVariables({ ...content, text: content.text ?? null });
  } catch (error) {
    if (error instanceof TemplateError) throw new AppError('template_error', error.message);
    throw error;
  }
};

@Injectable()
export class TemplatesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly emails: EmailsService,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
  ) {}

  starters() {
    return { locales: LOCALES, data: STARTERS };
  }

  async list(orgId: string, query: TemplatesQuery) {
    const { where, ...args } = pageArgs(query);
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.emailTemplate.findMany({
        ...args,
        where: { ...where, ...(query.projectId && { projectId: query.projectId }) },
        select: TEMPLATE,
      }),
    );
    return toPage(rows, query);
  }

  async get(orgId: string, id: string) {
    const template = await this.db.withTenant(orgId, (tx) =>
      tx.emailTemplate.findUnique({
        where: { id },
        select: {
          ...TEMPLATE,
          versions: {
            orderBy: TEMPLATE.versions.orderBy,
            omit: { organizationId: true, templateId: true },
          },
        },
      }),
    );
    if (!template) throw notFound('Template');
    return template;
  }

  create(orgId: string, dto: CreateTemplateDto, actor: Actor) {
    const { starter, ...fields } = dto;
    const starters = starter ? STARTERS.filter(({ key }) => key === starter) : [];
    if (starter && starters.length === 0) throw notFound('Starter template');
    return this.db.withTenant(orgId, async (tx) => {
      await this.checkProject(tx, dto.projectId);
      const template = await tx.emailTemplate.create({
        data: { ...fields, organizationId: orgId },
      });
      await tx.emailTemplateVersion.createMany({
        data: starters.map(({ locale, subject, html, text, sampleData }) => ({
          organizationId: orgId,
          templateId: template.id,
          version: 1,
          locale,
          subject,
          html,
          text,
          sampleData,
        })),
      });
      await this.record(tx, actor, 'template.created', template);
      return this.find(tx, template.id);
    });
  }

  update(orgId: string, id: string, dto: UpdateTemplateDto, actor: Actor) {
    return this.change(orgId, id, actor, 'template.updated', async (tx) => {
      await tx.emailTemplate.update({ where: { id }, data: dto });
    });
  }

  remove(orgId: string, id: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      const template = await this.lock(tx, id);
      await tx.emailTemplate.delete({ where: { id } });
      await this.record(tx, actor, 'template.deleted', template);
    });
  }

  /** Copies the newest version of every language as a draft. */
  duplicate(orgId: string, id: string, dto: DuplicateTemplateDto, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const source = await this.lock(tx, id);
      const projectId = dto.projectId ?? source.projectId;
      await this.checkProject(tx, projectId);
      const versions = await tx.emailTemplateVersion.findMany({
        where: { templateId: id },
        orderBy: [{ locale: 'asc' }, { version: 'desc' }],
        distinct: ['locale'],
      });
      const { defaultLocale } = source;
      const copy = await tx.emailTemplate.create({
        data: { organizationId: orgId, projectId, key: dto.key, name: dto.name, defaultLocale },
      });
      await tx.emailTemplateVersion.createMany({
        data: versions.map(({ locale, subject, html, text, sampleData }) => ({
          organizationId: orgId,
          templateId: copy.id,
          version: 1,
          locale,
          subject,
          html,
          text,
          sampleData: sampleData as Prisma.InputJsonValue,
        })),
      });
      await this.record(tx, actor, 'template.created', copy);
      return this.find(tx, copy.id);
    });
  }

  saveDraft(orgId: string, id: string, locale: string, dto: DraftDto, actor: Actor) {
    variablesOf(dto);
    return this.change(orgId, id, actor, 'template.draft_saved', (tx) =>
      this.writeDraft(tx, orgId, id, locale, dto),
    );
  }

  discardDraft(orgId: string, id: string, locale: string, actor: Actor) {
    return this.change(orgId, id, actor, 'template.draft_discarded', async (tx) => {
      const { count } = await tx.emailTemplateVersion.deleteMany({
        where: { templateId: id, locale, status: 'draft' },
      });
      if (count === 0) throw notFound('Draft');
    });
  }

  publish(orgId: string, id: string, locale: string, actor: Actor) {
    return this.change(orgId, id, actor, 'template.published', (tx) =>
      this.publishDraft(tx, id, locale),
    );
  }

  preview({ data, ...content }: PreviewDto) {
    const variables = variablesOf(content);
    return { variables, ...render({ ...content, text: content.text ?? null }, data) };
  }

  /** Sends the draft, or the newest version, with its sample data through the normal queue. */
  async sendTest(orgId: string, id: string, dto: TestTemplateDto, actor: Actor) {
    await this.limiter.consume(`template-test:${orgId}`, 60, 60 * 60);
    const { version, project } = await this.db.withTenant(orgId, async (tx) => {
      const template = await this.lock(tx, id);
      const version = await tx.emailTemplateVersion.findFirst({
        where: { templateId: id, locale: dto.locale },
        orderBy: { version: 'desc' },
      });
      if (!version) throw notFound('Template version');
      await this.record(tx, actor, 'template.test_sent', template, { to: dto.to });
      const project = await tx.project.findUniqueOrThrow({ where: { id: template.projectId } });
      return { version, project };
    });
    const sample = version.sampleData as Record<string, unknown>;
    const content = render(version, { unsubscribeUrl: '#', ...sample });
    return this.emails.accept(project, {
      ...content,
      from: dto.from,
      to: [dto.to],
      priority: 'high',
      metadata: { templateTest: id },
    });
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  async listForProject({ project }: ApiKeyAuth, query: TemplatesQuery) {
    return this.list(project.organizationId, { ...query, projectId: project.id });
  }

  async getForProject({ project }: ApiKeyAuth, key: string) {
    const id = await this.db.withTenant(project.organizationId, async (tx) => {
      const template = await tx.emailTemplate.findUnique({
        where: { projectId_key: { projectId: project.id, key } },
        select: { id: true },
      });
      return template?.id;
    });
    if (!id) throw notFound('Template');
    return this.get(project.organizationId, id);
  }

  /** Creates the template when needed, and stores the content as its draft or next version. */
  async push({ project }: ApiKeyAuth, dto: PushTemplateDto, actor: Actor) {
    variablesOf(dto);
    const { id: projectId, organizationId } = project;
    const locale = dto.locale ?? 'tr';
    return this.db.withTenant(organizationId, async (tx) => {
      const where = { projectId_key: { projectId, key: dto.key } };
      let template = await tx.emailTemplate.findUnique({ where });
      if (!template) {
        if (!dto.name) throw new AppError('validation_failed', 'A new template needs a name');
        const { key, name } = dto;
        template = await tx.emailTemplate.create({
          data: { organizationId, projectId, key, name, defaultLocale: locale },
        });
      }
      await this.lock(tx, template.id);
      await this.writeDraft(tx, organizationId, template.id, locale, dto);
      if (dto.publish) await this.publishDraft(tx, template.id, locale);
      await tx.emailTemplate.update({
        where: { id: template.id },
        data: { updatedAt: new Date(), ...(dto.name && { name: dto.name }) },
      });
      await this.record(tx, actor, 'template.pushed', template);
      return this.find(tx, template.id);
    });
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** Published versions never change, so an old email always shows what was really sent. */
  private async writeDraft(
    tx: Tx,
    organizationId: string,
    templateId: string,
    locale: string,
    { subject, html, text, sampleData }: DraftDto,
  ) {
    const newest = await tx.emailTemplateVersion.findFirst({
      where: { templateId, locale },
      orderBy: { version: 'desc' },
    });
    const content = {
      subject,
      html,
      text: text || null,
      ...(sampleData && { sampleData: sampleData as Prisma.InputJsonObject }),
    };
    if (newest?.status === 'draft') {
      await tx.emailTemplateVersion.update({ where: { id: newest.id }, data: content });
    } else {
      await tx.emailTemplateVersion.create({
        data: {
          organizationId,
          templateId,
          locale,
          version: (newest?.version ?? 0) + 1,
          ...content,
        },
      });
    }
  }

  private async publishDraft(tx: Tx, templateId: string, locale: string) {
    const { count } = await tx.emailTemplateVersion.updateMany({
      where: { templateId, locale, status: 'draft' },
      data: { status: 'published', publishedAt: new Date() },
    });
    if (count === 0) throw new AppError('conflict', 'There is no draft to publish');
  }

  private change(
    orgId: string,
    id: string,
    actor: Actor,
    action: string,
    apply: (tx: Tx) => Promise<void>,
  ) {
    return this.db.withTenant(orgId, async (tx) => {
      const template = await this.lock(tx, id);
      await apply(tx);
      await tx.emailTemplate.update({ where: { id }, data: { updatedAt: new Date() } });
      await this.record(tx, actor, action, template);
      return this.find(tx, id);
    });
  }

  /** Serializes changes, so a language never gets two drafts. */
  private async lock(tx: Tx, id: string): Promise<EmailTemplate> {
    await tx.$queryRaw`SELECT 1 FROM email_templates WHERE id = ${id}::uuid FOR UPDATE`;
    const template = await tx.emailTemplate.findUnique({ where: { id } });
    if (!template) throw notFound('Template');
    return template;
  }

  private find = (tx: Tx, id: string) =>
    tx.emailTemplate.findUniqueOrThrow({ where: { id }, select: TEMPLATE });

  private async checkProject(tx: Tx, id: string) {
    const project = await tx.project.findUnique({ where: { id } });
    if (!project || project.status === 'archived') throw notFound('Project');
  }

  private record(
    tx: Tx,
    actor: Actor,
    action: string,
    { id, organizationId, key }: EmailTemplate,
    data: Record<string, string> = {},
  ) {
    return this.audit.record(tx, actor, {
      action,
      organizationId,
      targetType: 'template',
      targetId: id,
      data: { key, ...data },
    });
  }
}

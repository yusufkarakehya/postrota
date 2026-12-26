import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Database, Project } from '@postrota/database';
import { renderTemplate, systemTemplate } from '@postrota/email-templates';
import { AppError, notFound } from '@postrota/shared';
import { EmailsService } from '../emails/emails.service.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import { SYSTEM_EMAIL_KEY as KEY, systemEmailSetting } from './system-email-setting.js';
import type { SystemEmailDto } from './system.dto.js';

/** Emails of Postrota itself. They are sent through one of its own projects, chosen by an admin. */
@Injectable()
export class SystemMailService {
  private readonly logger = new Logger(SystemMailService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly emails: EmailsService,
    private readonly audit: AuditService,
  ) {}

  async read() {
    const row = await this.db.client.systemSetting.findUnique({ where: { key: KEY } });
    return row ? systemEmailSetting.parse(row.value) : null;
  }

  async isConfigured(): Promise<boolean> {
    return (await this.read()) !== null;
  }

  async write(value: SystemEmailDto, actor: Actor) {
    await this.emails.checkSender(await this.project(value.projectId), value.from);
    await this.db.withSystem(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: KEY },
        create: { key: KEY, value: { ...value } },
        update: { value: { ...value } },
      });
      await this.audit.record(tx, actor, {
        action: 'system.email_set',
        data: { projectId: value.projectId, from: value.from },
      });
    });
    return this.read();
  }

  async clear(actor: Actor): Promise<void> {
    await this.db.withSystem(async (tx) => {
      await tx.systemSetting.deleteMany({ where: { key: KEY } });
      await this.audit.record(tx, actor, { action: 'system.email_cleared' });
    });
  }

  async sendTest(to: string) {
    const current = await this.read();
    if (!current) throw new AppError('conflict', 'Choose a project and a sender first');
    return this.emails.accept(await this.project(current.projectId), {
      from: current.from,
      to: [to],
      subject: 'Postrota',
      text: 'Postrota sistem e-postaları çalışıyor. / Postrota system emails are working.',
    });
  }

  /** Returns false when the email could not be queued. What it announces has already happened. */
  async send(
    kind: Parameters<typeof systemTemplate>[0],
    to: string,
    data: Record<string, string>,
  ): Promise<boolean> {
    try {
      const current = await this.read();
      if (!current) return false;
      const content = renderTemplate(systemTemplate(kind, current.locale), {
        appName: 'Postrota',
        expiresIn: current.locale === 'tr' ? '1 saat' : '1 hour',
        ...data,
      });
      await this.emails.accept(await this.project(current.projectId), {
        ...content,
        from: current.from,
        to: [to],
        priority: 'high',
      });
      return true;
    } catch (error) {
      this.logger.error({ err: error, kind }, 'A system email could not be queued');
      return false;
    }
  }

  private async project(id: string): Promise<Project> {
    const project = await this.db.withSystem((tx) => tx.project.findUnique({ where: { id } }));
    if (!project) throw notFound('Project');
    return project;
  }
}

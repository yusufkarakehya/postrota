import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  findSuppressed,
  type Database,
  type Email,
  type Prisma,
  type Project,
  type Tx,
} from '@postrota/database';
import { renderTemplate, TemplateError } from '@postrota/email-templates';
import {
  AppError,
  attachmentContext,
  Keyring,
  notFound,
  quotaWindow,
  sealContent,
} from '@postrota/shared';
import { isEmail } from 'class-validator';
import type { ApiKeyAuth } from '../access/access.js';
import { pageArgs, toPage } from '../common/pagination.js';
import { CONFIG, type Config } from '../config.js';
import { DATABASE } from '../infra/infra.module.js';
import type { ListEmailsQuery, SendEmailDto } from './emails.dto.js';

/** Bodies are left out on purpose: they can hold passcodes and reset links. */
export const EMAIL = {
  id: true,
  status: true,
  priority: true,
  category: true,
  scheduledAt: true,
  fromEmail: true,
  fromName: true,
  to: true,
  cc: true,
  bcc: true,
  replyTo: true,
  subject: true,
  tags: true,
  metadata: true,
  attemptCount: true,
  lastErrorCategory: true,
  lastErrorMessage: true,
  createdAt: true,
  acceptedAt: true,
  deliveredAt: true,
} as const;

/** Accepts `a@b.com`, `Name <a@b.com>` and `"Name" <a@b.com>`. */
export function parseFrom(value: string): { email: string; name: string | null } {
  const match = /^\s*(?:"([^"]*)"|([^"<>]*))\s*<([^<>\s]+)>\s*$/.exec(value);
  const email = (match?.[3] ?? value).trim().toLowerCase();
  const name = (match?.[1] ?? match?.[2] ?? '').trim();
  if (!isEmail(email) || /\p{Cc}/u.test(name)) {
    throw new AppError('validation_failed', 'from must be an email or "Name <email>"');
  }
  return { email, name: name || null };
}

const lowerDomain = (email: string) => {
  const at = email.lastIndexOf('@');
  return email.slice(0, at) + email.slice(at).toLowerCase();
};
const addresses = (list: string[] = []) => [...new Set(list.map(lowerDomain))];

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_SCHEDULE_MS = 30 * 24 * 60 * 60 * 1000;
const UNSUBSCRIBE_URL = '{{unsubscribeUrl}}';
export const UNSUBSCRIBE_CONTEXT = 'unsubscribe';

export type Accepted = Pick<Email, 'id' | 'status'>;

@Injectable()
export class EmailsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
    private readonly keyring: Keyring,
  ) {}

  send({ project, apiKey }: ApiKeyAuth, dto: SendEmailDto, idempotencyKey: string | null) {
    return this.accept(project, dto, { apiKeyId: apiKey.id, idempotencyKey });
  }

  /** Each email succeeds or fails on its own, in the order of the request. */
  async sendBatch(auth: ApiKeyAuth, emails: SendEmailDto[], idempotencyKey: string | null) {
    const results = [];
    for (const [index, dto] of emails.entries()) {
      try {
        results.push(await this.send(auth, dto, idempotencyKey && `${idempotencyKey}/${index}`));
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        const { code, message, details } = error;
        results.push({ error: { code, message, details } });
      }
    }
    return { data: results };
  }

  /** The only way an email enters the system: API, batch, test emails and Postrota's own emails. */
  accept(
    project: Project,
    dto: SendEmailDto,
    { apiKeyId = null, idempotencyKey = null }: AcceptOptions = {},
  ): Promise<Accepted> {
    if (project.status !== 'active') {
      throw new AppError('project_paused', 'This project is paused');
    }
    const [to, cc, bcc] = [addresses(dto.to), addresses(dto.cc), addresses(dto.bcc)];
    const units = to.length + cc.length + bcc.length;
    if (units > 50) {
      throw new AppError('validation_failed', 'An email can have at most 50 recipients in total');
    }
    const category = dto.category ?? 'transactional';
    if (category === 'marketing' && units !== 1) {
      throw new AppError('validation_failed', 'A marketing email needs exactly one recipient');
    }
    if (dto.template ? (dto.subject ?? dto.html ?? dto.text) : !(dto.html || dto.text)) {
      throw new AppError('validation_failed', 'Send either a template, or a subject with a body');
    }
    if (!dto.template && !dto.subject) {
      throw new AppError('validation_failed', 'subject is required');
    }
    const from = parseFrom(dto.from);
    const scheduledAt = this.parseSchedule(dto.scheduledAt);
    const attachments = parseAttachments(dto);
    const request = canonicalJson(dto);
    const { organizationId } = project;

    return this.db.withTenant(organizationId, async (tx) => {
      if (idempotencyKey) {
        const previous = await this.findPrevious(tx, project.id, idempotencyKey, request);
        if (previous) return previous;
      }
      const sender = await this.authorizeSender(tx, project, from.email);
      const recipients = { to, cc, bcc, category, fromEmail: from.email, projectId: project.id };
      const suppressed = await findSuppressed(tx, recipients);
      if (suppressed.length > 0) {
        throw new AppError('recipient_suppressed', 'Recipients are on the suppression list', {
          recipients: suppressed,
        });
      }
      if (dto.providerId) await this.checkProvider(tx, project.id, dto.providerId);
      const { subject, templateVersionId, ...content } = await this.content(tx, project.id, dto);
      const headers = { ...dto.headers };
      if (category === 'marketing') this.addUnsubscribe(content, headers, project.id, to[0]!);

      const messageId = `${randomUUID()}@${sender.domain.name}`;
      const dueAt = scheduledAt ?? new Date();
      const [created] = await tx.email.createManyAndReturn({
        data: [
          {
            organizationId,
            apiKeyId,
            idempotencyKey,
            requestHash: idempotencyKey && this.keyring.fingerprint(request),
            messageId,
            status: scheduledAt ? 'scheduled' : 'queued',
            priority: dto.priority ?? 'normal',
            ...recipients,
            fromName: from.name ?? sender.displayName,
            replyTo: addresses(dto.replyTo),
            subject,
            templateVersionId,
            ...sealContent(this.keyring, messageId, { ...content, headers }),
            scheduledAt,
            nextActionAt: dueAt,
            requestedProviderId: dto.providerId ?? null,
            ...(dto.tags && { tags: dto.tags.map(({ name, value }) => ({ name, value })) }),
            ...(dto.metadata && { metadata: dto.metadata as Prisma.InputJsonObject }),
          },
        ],
        skipDuplicates: true,
        select: { id: true, status: true },
      });
      if (!created) {
        // A concurrent request with the same key committed while this insert was waiting.
        const winner = await this.findPrevious(tx, project.id, idempotencyKey!, request);
        if (!winner) throw new AppError('conflict', 'Please retry the request');
        return winner;
      }
      if (attachments.length > 0) {
        await tx.emailAttachment.createMany({
          data: attachments.map(({ content: bytes, ...file }) => {
            const sealed = this.keyring.encryptBytes(bytes, attachmentContext(messageId));
            return {
              ...file,
              organizationId,
              emailId: created.id,
              keyVersion: sealed.keyVersion,
              content: sealed.ciphertext,
            };
          }),
        });
      }
      await queueEmail(
        tx,
        { ...created, organizationId, priority: dto.priority ?? 'normal' },
        dueAt,
      );
      // Last, because it locks the counter of the project until the commit.
      await this.countUsage(tx, project, units);
      return created;
    });
  }

  /** Throws unless the project may send from this address now. */
  async checkSender(project: Project, from: string): Promise<void> {
    await this.db.withTenant(project.organizationId, (tx) =>
      this.authorizeSender(tx, project, parseFrom(from).email),
    );
  }

  private parseSchedule(value: string | undefined): Date | null {
    if (value === undefined) return null;
    const date = new Date(value);
    const delay = date.getTime() - Date.now();
    if (!(delay <= MAX_SCHEDULE_MS)) {
      throw new AppError('validation_failed', 'scheduledAt can be at most 30 days ahead');
    }
    return delay > 0 ? date : null;
  }

  private async content(
    tx: Tx,
    projectId: string,
    { template, subject, html, text }: SendEmailDto,
  ) {
    if (!template) {
      return {
        subject: subject!,
        html: html ?? null,
        text: text ?? null,
        templateVersionId: null,
      };
    }
    const version = await findPublished(tx, projectId, template.key, template.locale);
    // Filled in later, because the address belongs to the recipient.
    const data = { unsubscribeUrl: UNSUBSCRIBE_URL, ...template.data };
    return { ...render(version, data), templateVersionId: version.id };
  }

  private addUnsubscribe(
    content: { html: string | null; text: string | null },
    headers: Record<string, string>,
    projectId: string,
    recipient: string,
  ) {
    const token = this.keyring.seal([projectId, recipient], UNSUBSCRIBE_CONTEXT);
    const url = `${this.config.API_PUBLIC_URL}/unsubscribe/${token}`;
    content.html = content.html?.replaceAll(UNSUBSCRIBE_URL, url) ?? null;
    content.text = content.text?.replaceAll(UNSUBSCRIBE_URL, url) ?? null;
    for (const name of Object.keys(headers)) {
      if (/^list-unsubscribe(-post)?$/i.test(name)) delete headers[name];
    }
    headers['List-Unsubscribe'] = `<${url}>`;
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
  }

  private async checkProvider(tx: Tx, projectId: string, id: string) {
    const provider = await tx.provider.findFirst({
      where: { id, enabled: true, projects: { some: { projectId } } },
      select: { id: true },
    });
    if (!provider)
      throw new AppError('validation_failed', 'This project may not use this provider');
  }

  private async countUsage(tx: Tx, project: Project, units: number) {
    const limits = { day: project.dailyQuota, month: project.monthlyQuota };
    for (const period of ['day', 'month'] as const) {
      const { start, end } = quotaWindow(period, new Date());
      const [row] = await tx.$queryRaw<{ used: number }[]>`
        INSERT INTO project_usage ("projectId", "organizationId", period, "periodStart", used)
        VALUES (${project.id}::uuid, ${project.organizationId}::uuid, ${period}::"UsagePeriod",
                ${start}, ${units}::int)
        ON CONFLICT ("projectId", period, "periodStart")
        DO UPDATE SET used = project_usage.used + ${units}::int
        RETURNING used`;
      const limit = limits[period];
      if (limit !== null && row!.used > limit) {
        throw new AppError(
          'quota_exceeded',
          `The ${period === 'day' ? 'daily' : 'monthly'} quota of this project is used up`,
          { limit, used: row!.used - units },
          Math.ceil((end.getTime() - Date.now()) / 1000),
        );
      }
    }
  }

  async list({ project }: ApiKeyAuth, query: ListEmailsQuery) {
    const { where, ...args } = pageArgs(query);
    const rows = await this.db.withTenant(project.organizationId, (tx) =>
      tx.email.findMany({
        ...args,
        where: {
          ...where,
          projectId: project.id,
          ...(query.status && { status: query.status }),
          ...(query.to && { to: { has: query.to } }),
        },
        select: EMAIL,
      }),
    );
    return toPage(rows, query);
  }

  async get({ project }: ApiKeyAuth, id: string) {
    const email = await this.db.withTenant(project.organizationId, (tx) =>
      tx.email.findFirst({
        where: { id, projectId: project.id },
        select: {
          ...EMAIL,
          attempts: {
            orderBy: { number: 'asc' },
            select: {
              number: true,
              status: true,
              providerMessageId: true,
              errorCategory: true,
              errorCode: true,
              errorMessage: true,
              durationMs: true,
              startedAt: true,
              provider: { select: { id: true, name: true, type: true } },
            },
          },
          events: {
            orderBy: { id: 'asc' },
            select: { type: true, recipient: true, occurredAt: true },
          },
        },
      }),
    );
    if (!email) throw notFound('Email');
    return email;
  }

  cancel({ project }: ApiKeyAuth, id: string) {
    return this.db.withTenant(project.organizationId, async (tx) => {
      // The worker claims emails with the same status condition, so only one side can win.
      const { count } = await tx.email.updateMany({
        where: {
          id,
          projectId: project.id,
          status: { in: ['queued', 'scheduled', 'deferred'] },
        },
        data: { status: 'cancelled', nextActionAt: null },
      });
      const email = await tx.email.findFirst({
        where: { id, projectId: project.id },
        select: { id: true, status: true },
      });
      if (!email) throw notFound('Email');
      if (count === 0) {
        throw new AppError(
          'not_cancellable',
          `An email that is ${email.status} cannot be cancelled`,
        );
      }
      return email;
    });
  }

  private async findPrevious(tx: Tx, projectId: string, idempotencyKey: string, request: string) {
    const previous: Pick<Email, 'id' | 'status' | 'requestHash'> | null = await tx.email.findUnique(
      {
        where: { projectId_idempotencyKey: { projectId, idempotencyKey } },
        select: { id: true, status: true, requestHash: true },
      },
    );
    if (!previous) return null;
    if (!previous.requestHash || !this.keyring.hasFingerprint(request, previous.requestHash)) {
      throw new AppError(
        'idempotency_conflict',
        'This Idempotency-Key was already used with a different request',
      );
    }
    return { id: previous.id, status: previous.status };
  }

  private async authorizeSender(tx: Tx, project: Project, email: string) {
    const sender = await tx.sender.findFirst({
      where: {
        email,
        enabled: true,
        domain: { verifiedAt: { not: null } },
        projects: { some: { projectId: project.id } },
      },
      include: { domain: true },
    });
    if (!sender) {
      throw new AppError('sender_not_allowed', `This project may not send from ${email}`);
    }
    return sender;
  }
}

interface AcceptOptions {
  apiKeyId?: string | null;
  idempotencyKey?: string | null;
}

/** Announces the email to the worker in the same transaction that changes it. */
export async function queueEmail(
  tx: Tx,
  email: Pick<Email, 'id' | 'organizationId' | 'priority'>,
  dueAt: Date,
): Promise<void> {
  await tx.outboxEvent.create({
    data: {
      organizationId: email.organizationId,
      type: 'email.process',
      aggregateId: email.id,
      payload: { priority: email.priority, dueAt: dueAt.getTime() },
      availableAt: dueAt,
    },
  });
}

/** The published version in the wanted language, or else in the default one. */
export async function findPublished(tx: Tx, projectId: string, key: string, locale?: string) {
  const template = await tx.emailTemplate.findUnique({
    where: { projectId_key: { projectId, key } },
  });
  if (!template) throw notFound(`Template ${key}`);
  const wanted = locale ?? template.defaultLocale;
  const versions = await tx.emailTemplateVersion.findMany({
    where: {
      templateId: template.id,
      status: 'published',
      locale: { in: [wanted, template.defaultLocale] },
    },
    orderBy: { version: 'desc' },
  });
  const version = versions.find((item) => item.locale === wanted) ?? versions[0];
  if (!version) throw new AppError('template_error', `Template ${key} is not published`);
  return version;
}

export function render(...args: Parameters<typeof renderTemplate>) {
  try {
    return renderTemplate(...args);
  } catch (error) {
    if (error instanceof TemplateError) throw new AppError('template_error', error.message);
    throw error;
  }
}

function parseAttachments({ attachments = [] }: SendEmailDto) {
  const files = attachments.map(({ filename, contentType, contentId, content }) => {
    const bytes = Buffer.from(content, 'base64');
    return {
      filename,
      contentType,
      contentId: contentId ?? null,
      content: bytes,
      size: bytes.length,
    };
  });
  if (files.reduce((sum, { size }) => sum + size, 0) > MAX_ATTACHMENT_BYTES) {
    throw new AppError('payload_too_large', 'Attachments can have at most 10 MB in total');
  }
  return files;
}

/** JSON with sorted keys, so property order does not change the hash. */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );

import { Inject, Injectable } from '@nestjs/common';
import type { Database, Email, Prisma, Tx } from '@postrota/database';
import { AppError, DISMISSED, firstIdAt, notFound } from '@postrota/shared';
import { toPage } from '../common/pagination.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import type { EmailFilters, ManageEmailsQuery } from './emails.dto.js';
import { EMAIL, queueEmail } from './emails.service.js';

const PROVIDER = { id: true, name: true, type: true } as const;
const ROW = {
  ...EMAIL,
  bodyPurgedAt: true,
  project: { select: { id: true, name: true } },
  attempts: {
    orderBy: { number: 'desc' as const },
    take: 1,
    select: { provider: { select: PROVIDER } },
  },
} as const;

const present = ({ attempts, ...email }: Prisma.EmailGetPayload<{ select: typeof ROW }>) => ({
  ...email,
  provider: attempts[0]?.provider ?? null,
});

const EXPORT_LIMIT = 50_000;
const EXPORT_BATCH = 1000;
const COLUMNS = [
  'id',
  'createdAt',
  'status',
  'project',
  'provider',
  'from',
  'to',
  'cc',
  'bcc',
  'subject',
  'attempts',
  'error',
];

/** Spreadsheets run cells that start with these characters as formulas. */
export function csvCell(value: string | number): string {
  const text = String(value);
  const safe = /^[\t\r\n]|^\s*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

@Injectable()
export class ManageEmailsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, query: ManageEmailsQuery) {
    const rows = await this.find(orgId, query, query.limit + 1, query.cursor);
    return toPage(rows, query);
  }

  private async find(orgId: string, filters: EmailFilters, take: number, cursor?: string) {
    const { order } = filters;
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.email.findMany({
        where: {
          AND: [
            this.where(filters),
            cursor ? { id: order === 'asc' ? { gt: cursor } : { lt: cursor } } : {},
          ],
        },
        orderBy: { id: order },
        take,
        select: ROW,
      }),
    );
    return rows.map(present);
  }

  private where(filters: EmailFilters): Prisma.EmailWhereInput {
    const { status, projectId, providerId, from, to, search, since, until } = filters;
    return {
      ...(status && { status: { in: status } }),
      ...(projectId && { projectId }),
      ...(providerId && { attempts: { some: { providerId } } }),
      ...(from && { fromEmail: from }),
      ...(to && { OR: [{ to: { has: to } }, { cc: { has: to } }, { bcc: { has: to } }] }),
      ...(search && { subject: { contains: search, mode: 'insensitive' } }),
      // Ids start with their creation time, and they have an index.
      ...((since || until) && {
        id: {
          ...(since && { gte: firstIdAt(new Date(since)) }),
          ...(until && { lt: firstIdAt(new Date(until)) }),
        },
      }),
    };
  }

  recordExport(orgId: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, (tx) =>
      this.audit.record(tx, actor, { action: 'emails.exported', organizationId: orgId }),
    );
  }

  async *exportRows(orgId: string, filters: EmailFilters): AsyncGenerator<string> {
    // The mark makes Excel read the file as UTF-8.
    yield `\uFEFF${COLUMNS.map(csvCell).join(',')}\r\n`;
    let cursor: string | undefined;
    for (let count = 0; count < EXPORT_LIMIT; count += EXPORT_BATCH) {
      const rows = await this.find(orgId, filters, EXPORT_BATCH, cursor);
      if (rows.length > 0) {
        yield (
          rows
            .map((row) =>
              [
                row.id,
                row.createdAt.toISOString(),
                row.status,
                row.project.name,
                row.provider?.name ?? '',
                row.fromEmail,
                row.to.join(' '),
                row.cc.join(' '),
                row.bcc.join(' '),
                row.subject,
                row.attemptCount,
                row.lastErrorMessage ?? '',
              ]
                .map(csvCell)
                .join(','),
            )
            .join('\r\n') + '\r\n'
        );
      }
      if (rows.length < EXPORT_BATCH) return;
      cursor = rows.at(-1)!.id;
    }
  }

  async get(orgId: string, id: string) {
    const email = await this.db.withTenant(orgId, (tx) =>
      tx.email.findUnique({
        where: { id },
        select: {
          ...EMAIL,
          messageId: true,
          bodyPurgedAt: true,
          nextActionAt: true,
          project: { select: { id: true, name: true } },
          templateVersion: {
            select: { version: true, locale: true, template: { select: { id: true, name: true } } },
          },
          attachments: { select: { id: true, filename: true, contentType: true, size: true } },
          attempts: {
            orderBy: { number: 'asc' },
            select: {
              id: true,
              number: true,
              status: true,
              providerMessageId: true,
              errorCategory: true,
              errorCode: true,
              errorMessage: true,
              durationMs: true,
              startedAt: true,
              finishedAt: true,
              provider: { select: PROVIDER },
            },
          },
          events: {
            orderBy: { occurredAt: 'asc' },
            select: { id: true, type: true, recipient: true, occurredAt: true, data: true },
          },
        },
      }),
    );
    if (!email) throw notFound('Email');
    return email;
  }

  cancel(orgId: string, id: string, actor: Actor) {
    return this.change(orgId, id, actor, 'email.cancelled', async (tx, email) => {
      if (!['queued', 'scheduled', 'deferred'].includes(email.status)) {
        throw new AppError(
          'not_cancellable',
          `An email that is ${email.status} cannot be cancelled`,
        );
      }
      await tx.email.update({ where: { id }, data: { status: 'cancelled', nextActionAt: null } });
    });
  }

  retry(orgId: string, id: string, acceptDuplicate: boolean, actor: Actor) {
    return this.change(orgId, id, actor, 'email.retried', async (tx, email) => {
      if (!['failed', 'rejected', 'unknown'].includes(email.status)) {
        throw new AppError('conflict', `An email that is ${email.status} cannot be sent again`);
      }
      if (email.bodyPurgedAt) {
        throw new AppError('conflict', 'The content of this email has been deleted');
      }
      if (email.status === 'unknown') {
        if (!acceptDuplicate) {
          throw new AppError('conflict', 'This email may already have been sent');
        }
        await tx.emailAttempt.updateMany({
          where: { emailId: id, errorCategory: 'unknown_outcome' },
          data: { errorCode: DISMISSED },
        });
      }
      const dueAt = new Date();
      await tx.email.update({ where: { id }, data: { status: 'queued', nextActionAt: dueAt } });
      await queueEmail(tx, email, dueAt);
    });
  }

  resolve(orgId: string, id: string, status: 'accepted' | 'failed', actor: Actor) {
    return this.change(orgId, id, actor, `email.resolved_${status}`, async (tx, email) => {
      if (email.status !== 'unknown') {
        throw new AppError('conflict', 'Only an email with an unknown outcome can be settled');
      }
      await tx.email.update({
        where: { id },
        data: { status, ...(status === 'accepted' && { acceptedAt: new Date() }) },
      });
    });
  }

  private change(
    orgId: string,
    id: string,
    actor: Actor,
    action: string,
    apply: (tx: Tx, email: Email) => Promise<void>,
  ) {
    return this.db.withTenant(orgId, async (tx) => {
      // The worker locks the row as well, so only one side can win.
      await tx.$queryRaw`SELECT 1 FROM emails WHERE id = ${id}::uuid FOR UPDATE`;
      const email = await tx.email.findUnique({ where: { id } });
      if (!email) throw notFound('Email');
      await apply(tx, email);
      await this.audit.record(tx, actor, {
        action,
        organizationId: orgId,
        targetType: 'email',
        targetId: id,
      });
      return tx.email.findUniqueOrThrow({ where: { id }, select: { id: true, status: true } });
    });
  }
}

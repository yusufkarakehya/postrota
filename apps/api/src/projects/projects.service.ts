import { Inject, Injectable } from '@nestjs/common';
import type { Database, Prisma, Tx } from '@postrota/database';
import { AppError, notFound } from '@postrota/shared';
import { pageArgs, toPage, type PageQuery } from '../common/pagination.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import type { CreateProjectDto, UpdateProjectDto } from './projects.dto.js';

export const PROJECT = {
  id: true,
  name: true,
  description: true,
  status: true,
  routingStrategy: true,
  defaultProviderId: true,
  allowPaidSending: true,
  dailyQuota: true,
  monthlyQuota: true,
  bodyRetentionDays: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Locks the row, so a project cannot be archived while it is being changed. */
export async function lockActiveProject(tx: Tx, projectId: string) {
  await tx.$queryRaw`SELECT 1 FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
  const project = await tx.project.findUnique({ where: { id: projectId }, select: PROJECT });
  if (!project) throw notFound('Project');
  if (project.status === 'archived') throw new AppError('conflict', 'Project is archived');
  return project;
}

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, page: PageQuery) {
    const rows = await this.db.withTenant(orgId, (tx) =>
      tx.project.findMany({ ...pageArgs(page), select: PROJECT }),
    );
    return toPage(rows, page);
  }

  async get(orgId: string, projectId: string) {
    const project = await this.db.withTenant(orgId, (tx) =>
      tx.project.findUnique({
        where: { id: projectId },
        select: {
          ...PROJECT,
          providers: { select: { provider: { select: { id: true, name: true, type: true } } } },
          senders: { select: { sender: { select: { id: true, email: true } } } },
        },
      }),
    );
    if (!project) throw notFound('Project');
    return {
      ...project,
      providers: project.providers.map(({ provider }) => provider),
      senders: project.senders.map(({ sender }) => sender),
    };
  }

  assignProviders(orgId: string, projectId: string, ids: string[], actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      await lockActiveProject(tx, projectId);
      // Foreign keys ignore row-level security, so ownership is checked here.
      if ((await tx.provider.count({ where: { id: { in: ids } } })) !== ids.length) {
        throw notFound('Provider');
      }
      await tx.project.updateMany({
        where: { id: projectId, defaultProviderId: { notIn: ids } },
        data: { defaultProviderId: null },
      });
      await tx.projectProvider.deleteMany({ where: { projectId } });
      await tx.projectProvider.createMany({
        data: ids.map((providerId) => ({ organizationId: orgId, projectId, providerId })),
      });
      await this.record(tx, actor, 'project.providers_set', orgId, projectId, {
        ids: ids.join(','),
      });
    });
  }

  assignSenders(orgId: string, projectId: string, ids: string[], actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      await lockActiveProject(tx, projectId);
      if ((await tx.sender.count({ where: { id: { in: ids } } })) !== ids.length) {
        throw notFound('Sender');
      }
      await tx.projectSender.deleteMany({ where: { projectId } });
      await tx.projectSender.createMany({
        data: ids.map((senderId) => ({ organizationId: orgId, projectId, senderId })),
      });
      await this.record(tx, actor, 'project.senders_set', orgId, projectId, { ids: ids.join(',') });
    });
  }

  create(orgId: string, dto: CreateProjectDto, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      const project = await tx.project.create({
        data: { ...dto, organizationId: orgId },
        select: PROJECT,
      });
      await this.record(tx, actor, 'project.created', orgId, project.id, { name: project.name });
      return project;
    });
  }

  update(orgId: string, projectId: string, dto: UpdateProjectDto, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      await lockActiveProject(tx, projectId);
      const { defaultProviderId } = dto;
      if (defaultProviderId) {
        const where = { projectId_providerId: { projectId, providerId: defaultProviderId } };
        if (!(await tx.projectProvider.findUnique({ where }))) {
          throw new AppError('validation_failed', 'This project may not use this provider');
        }
      }
      const project = await tx.project.update({
        where: { id: projectId },
        data: dto,
        select: PROJECT,
      });
      await this.record(tx, actor, 'project.updated', orgId, projectId, { ...dto });
      return project;
    });
  }

  archive(orgId: string, projectId: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      await lockActiveProject(tx, projectId);
      await tx.project.update({ where: { id: projectId }, data: { status: 'archived' } });
      await this.record(tx, actor, 'project.archived', orgId, projectId);
    });
  }

  private record(
    tx: Tx,
    actor: Actor,
    action: string,
    organizationId: string,
    targetId: string,
    data?: Prisma.InputJsonObject,
  ) {
    return this.audit.record(tx, actor, {
      action,
      organizationId,
      targetType: 'project',
      targetId,
      ...(data && { data }),
    });
  }
}

import { Inject, Injectable } from '@nestjs/common';
import type { Database, Tx } from '@postrota/database';
import { AppError, generateApiKey, notFound } from '@postrota/shared';
import { pageArgs, toPage, type PageQuery } from '../common/pagination.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import type { CreateApiKeyDto } from './projects.dto.js';
import { lockActiveProject } from './projects.service.js';

const API_KEY = {
  id: true,
  name: true,
  publicId: true,
  scopes: true,
  expiresAt: true,
  revokedAt: true,
  lastUsedAt: true,
  createdAt: true,
} as const;

interface NewKey {
  organizationId: string;
  projectId: string;
  name: string;
  scopes: string[];
  expiresAt: Date | null;
}

@Injectable()
export class ApiKeysService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async list(orgId: string, projectId: string, page: PageQuery) {
    const { where, ...args } = pageArgs(page);
    const rows = await this.db.withTenant(orgId, async (tx) => {
      if (!(await tx.project.findUnique({ where: { id: projectId } }))) throw notFound('Project');
      return tx.apiKey.findMany({ ...args, where: { ...where, projectId }, select: API_KEY });
    });
    return toPage(rows, page);
  }

  create(orgId: string, projectId: string, dto: CreateApiKeyDto, actor: Actor) {
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && expiresAt <= new Date()) {
      throw new AppError('validation_failed', 'expiresAt must be in the future');
    }
    return this.db.withTenant(orgId, async (tx) => {
      await lockActiveProject(tx, projectId);
      const created = await this.insert(tx, {
        organizationId: orgId,
        projectId,
        name: dto.name,
        scopes: dto.scopes,
        expiresAt,
      });
      await this.record(tx, actor, 'api_key.created', orgId, created.id);
      return created;
    });
  }

  rotate(orgId: string, projectId: string, keyId: string, graceSeconds: number, actor: Actor) {
    return this.db.withTenant(orgId, async (tx) => {
      await lockActiveProject(tx, projectId);
      const now = new Date();
      const old = await tx.apiKey.findFirst({ where: { id: keyId, projectId } });
      if (!old) throw notFound('API key');
      if (old.revokedAt || (old.expiresAt && old.expiresAt <= now)) {
        throw new AppError('conflict', 'API key is no longer active');
      }
      const created = await this.insert(tx, {
        organizationId: orgId,
        projectId,
        name: old.name,
        scopes: old.scopes,
        expiresAt: old.expiresAt,
      });
      const graceEnd = new Date(now.getTime() + graceSeconds * 1000);
      await tx.apiKey.update({
        where: { id: keyId },
        data:
          graceSeconds === 0
            ? { revokedAt: now }
            : { expiresAt: old.expiresAt && old.expiresAt < graceEnd ? old.expiresAt : graceEnd },
      });
      await this.record(tx, actor, 'api_key.rotated', orgId, keyId, { replacedBy: created.id });
      return created;
    });
  }

  revoke(orgId: string, projectId: string, keyId: string, actor: Actor): Promise<void> {
    return this.db.withTenant(orgId, async (tx) => {
      const { count } = await tx.apiKey.updateMany({
        where: { id: keyId, projectId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count === 0) throw notFound('Active API key');
      await this.record(tx, actor, 'api_key.revoked', orgId, keyId);
    });
  }

  /** The only place the plain key exists. It is returned once and never stored. */
  private async insert(tx: Tx, data: NewKey) {
    const { key, publicId, hash } = generateApiKey();
    const row = await tx.apiKey.create({
      data: { ...data, publicId, keyHash: hash },
      select: API_KEY,
    });
    return { ...row, key };
  }

  private record(
    tx: Tx,
    actor: Actor,
    action: string,
    organizationId: string,
    targetId: string,
    data?: Record<string, string>,
  ) {
    return this.audit.record(tx, actor, {
      action,
      organizationId,
      targetType: 'api_key',
      targetId,
      ...(data && { data }),
    });
  }
}

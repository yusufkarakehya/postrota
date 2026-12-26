import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Database, User } from '@postrota/database';
import {
  AppError,
  notFound,
  parseApiKeyPublicId,
  tokenMatchesHash,
  type ApiKeyScope,
  type PermissionKey,
} from '@postrota/shared';
import { isUUID } from 'class-validator';
import type { Request } from 'express';
import { CONFIG, type Config } from '../config.js';
import { DATABASE } from '../infra/infra.module.js';
import { RateLimiter } from '../infra/rate-limiter.js';
import { isReservedForPlatform } from '../system/system-email-setting.js';
import { ACCESS_RULE, type AccessRule, type ApiKeyAuth, type UserAuth } from './access.js';

export interface AccessTokenPayload {
  sub: string;
  ver: number;
}

const LAST_USED_RESOLUTION_MS = 60_000;

const unauthenticated = (message = 'Authentication required') =>
  new AppError('unauthenticated', message);

function bearerToken(request: Request): string | null {
  const match = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '');
  return match?.[1] ?? null;
}

/** The only authentication and authorization gate. Registered globally, denies by default. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly limiter: RateLimiter,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_RULE, [
      context.getHandler(),
      context.getClass(),
    ]) ?? { kind: 'user' };
    const request = context.switchToHttp().getRequest<Request>();

    if (rule.kind === 'unlimited') return true;
    if (rule.kind === 'apiKey') {
      request.auth = await this.authenticateApiKey(request, rule.scope);
      return true;
    }
    await this.limiter.consume(`ip:${request.ip}`, this.config.RATE_LIMIT_PER_MINUTE, 60);
    if (rule.kind === 'user') request.auth = await this.authenticateUser(request, rule.permission);
    return true;
  }

  private async authenticateUser(
    request: Request,
    permission: PermissionKey | undefined,
  ): Promise<UserAuth> {
    const token = bearerToken(request);
    if (!token) throw unauthenticated();
    const payload = await this.jwt.verifyAsync<AccessTokenPayload>(token).catch(() => null);
    if (!payload) throw unauthenticated('Access token is invalid or expired');

    const user = await this.db.client.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.status !== 'active' || user.tokenVersion !== payload.ver) {
      throw unauthenticated('Session is no longer valid');
    }

    const orgId = request.params.orgId;
    if ((orgId === undefined) !== (permission === undefined)) {
      throw new Error(`Route ${request.path}: :orgId and @RequirePermission must be used together`);
    }
    const isOwner =
      permission !== undefined && (await this.authorizeInOrganization(user, orgId, permission));
    return { kind: 'user', user, isOwner };
  }

  private async authorizeInOrganization(user: User, orgId: unknown, permission: PermissionKey) {
    if (!isUUID(orgId)) throw notFound('Organization');
    const { organization, member, isReserved } = await this.db.withTenant(
      orgId as string,
      async (tx) => ({
        organization: await tx.organization.findUnique({ where: { id: orgId as string } }),
        member: await tx.organizationMember.findUnique({
          where: { organizationId_userId: { organizationId: orgId as string, userId: user.id } },
          include: { role: { include: { permissions: true } } },
        }),
        isReserved: !user.isSuperAdmin && (await isReservedForPlatform(tx, permission)),
      }),
    );
    if (!organization) throw notFound('Organization');
    if (user.isSuperAdmin) return true;
    // 404, not 403: outsiders must not learn which organizations exist.
    if (!member) throw notFound('Organization');
    if (organization.status !== 'active') {
      throw new AppError('forbidden', 'Organization is suspended');
    }
    if (!member.role.permissions.some((granted) => granted.permissionKey === permission)) {
      throw new AppError('forbidden', `Missing permission: ${permission}`);
    }
    if (isReserved) {
      throw new AppError(
        'forbidden',
        'This organization sends the emails of the platform, so only its administrators can change this',
      );
    }
    return member.role.key === 'owner';
  }

  private async authenticateApiKey(
    request: Request,
    scope: ApiKeyScope | undefined,
  ): Promise<ApiKeyAuth> {
    // Bounds database lookups. Generous, because many applications may share one address.
    const perIp = this.config.RATE_LIMIT_PER_MINUTE * 10;
    await this.limiter.consume(`key-ip:${request.ip}`, perIp, 60);
    const auth = await this.findApiKey(request);
    if (!auth) {
      await this.limiter.consume(`bad-key:${request.ip}`, 30, 60);
      throw unauthenticated('API key is missing, invalid, expired or revoked');
    }
    await this.limiter.consume(`key:${auth.apiKey.id}`, this.config.RATE_LIMIT_PER_MINUTE, 60);
    if (scope && !auth.apiKey.scopes.includes(scope)) {
      throw new AppError('insufficient_scope', `Missing scope: ${scope}`);
    }
    return auth;
  }

  private async findApiKey(request: Request): Promise<ApiKeyAuth | null> {
    const token = bearerToken(request);
    const publicId = token && parseApiKeyPublicId(token);
    if (!publicId) return null;

    return this.db.withSystem(async (tx) => {
      const found = await tx.apiKey.findUnique({
        where: { publicId },
        include: { project: true, organization: true },
      });
      if (!found || !tokenMatchesHash(token, found.keyHash)) return null;
      const { project, organization, ...apiKey } = found;
      const now = new Date();
      if (
        apiKey.revokedAt ||
        (apiKey.expiresAt && apiKey.expiresAt <= now) ||
        project.status === 'archived' ||
        organization.status !== 'active'
      ) {
        return null;
      }
      const staleBefore = new Date(now.getTime() - LAST_USED_RESOLUTION_MS);
      if (!apiKey.lastUsedAt || apiKey.lastUsedAt < staleBefore) {
        await tx.apiKey.updateMany({ where: { id: apiKey.id }, data: { lastUsedAt: now } });
      }
      return { kind: 'apiKey' as const, apiKey, project };
    });
  }
}

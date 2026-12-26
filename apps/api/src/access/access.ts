import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { ApiKey, Project, User } from '@postrota/database';
import { AppError, type ApiKeyScope, type PermissionKey } from '@postrota/shared';
import type { Request } from 'express';
import type { Actor } from '../infra/audit.service.js';

export type AccessRule =
  /** No authentication and no rate limit. Liveness check only. */
  | { kind: 'unlimited' }
  | { kind: 'public' }
  | { kind: 'user'; permission?: PermissionKey }
  | { kind: 'apiKey'; scope?: ApiKeyScope };

export const ACCESS_RULE = 'postrota:access';

/** Routes without any of these decorators require a signed-in user. */
export const Unlimited = () => SetMetadata(ACCESS_RULE, { kind: 'unlimited' } satisfies AccessRule);
export const Public = () => SetMetadata(ACCESS_RULE, { kind: 'public' } satisfies AccessRule);
/** Mandatory on every route with an :orgId parameter. */
export const RequirePermission = (permission: PermissionKey) =>
  SetMetadata(ACCESS_RULE, { kind: 'user', permission } satisfies AccessRule);
export const RequireApiKey = (scope?: ApiKeyScope) =>
  SetMetadata(ACCESS_RULE, { kind: 'apiKey', ...(scope && { scope }) } satisfies AccessRule);

export interface UserAuth {
  kind: 'user';
  user: User;
  /** True when the user may manage owners of the organization in the URL. */
  isOwner: boolean;
}
export interface ApiKeyAuth {
  kind: 'apiKey';
  apiKey: ApiKey;
  project: Project;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- how Express types are extended
  namespace Express {
    interface Request {
      auth?: UserAuth | ApiKeyAuth;
    }
  }
}

const requestOf = (context: ExecutionContext) => context.switchToHttp().getRequest<Request>();

export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { auth } = requestOf(context);
  if (auth?.kind !== 'user') throw new AppError('unauthenticated', 'Authentication required');
  return auth;
});

export const CurrentApiKey = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { auth } = requestOf(context);
  if (auth?.kind !== 'apiKey') throw new AppError('unauthenticated', 'API key required');
  return auth;
});

export const CurrentActor = createParamDecorator((_: unknown, context: ExecutionContext): Actor => {
  const request = requestOf(context);
  return {
    userId: request.auth?.kind === 'user' ? request.auth.user.id : null,
    ip: request.ip ?? null,
    requestId: request.id as string,
  };
});

export const ERROR_STATUS = {
  validation_failed: 400,
  unauthenticated: 401,
  invalid_credentials: 401,
  refresh_conflict: 401,
  invalid_login_code: 401,
  login_code_expired: 401,
  forbidden: 403,
  insufficient_scope: 403,
  registration_disabled: 403,
  sender_not_allowed: 403,
  project_paused: 403,
  not_found: 404,
  conflict: 409,
  last_owner: 409,
  idempotency_conflict: 409,
  not_cancellable: 409,
  payload_too_large: 413,
  recipient_suppressed: 422,
  template_error: 422,
  quota_exceeded: 429,
  rate_limited: 429,
  internal_error: 500,
  service_unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface ErrorResponse {
  error: { code: ErrorCode; message: string; details?: unknown; requestId?: string };
}

export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'AppError';
    this.status = ERROR_STATUS[code];
  }
}

export const notFound = (what: string) => new AppError('not_found', `${what} not found`);

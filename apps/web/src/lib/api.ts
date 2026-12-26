import type { ErrorCode, ErrorResponse } from '@postrota/shared';
import type { Session } from '@postrota/api/contract';

const MESSAGES: Partial<Record<ErrorCode, string>> = {
  unauthenticated: 'Oturumun sona erdi. Tekrar giriş yap.',
  invalid_credentials: 'E-posta veya şifre yanlış.',
  invalid_login_code: 'Kod yanlış.',
  login_code_expired: 'Bu kodun süresi doldu veya çok fazla yanlış denendi. Yeniden giriş yap.',
  forbidden: 'Bunun için yetkin yok.',
  not_found: 'Aradığın kayıt bulunamadı.',
  last_owner: 'Kuruluşta en az bir sahip kalmalı.',
  sender_not_allowed: 'Bu gönderen adresi kullanılamıyor: doğrulanmış ve projeye atanmış olmalı.',
  project_paused: 'Bu proje duraklatılmış.',
  recipient_suppressed: 'Alıcı engel listesinde.',
  quota_exceeded: 'Projenin kotası doldu.',
  rate_limited: 'Çok fazla istek yapıldı. Biraz bekleyip tekrar dene.',
  registration_disabled: 'Kayıt kapalı.',
  internal_error: 'Sunucuda bir hata oluştu.',
  service_unavailable: 'Servis şu anda yanıt vermiyor. Biraz sonra tekrar dene.',
  not_cancellable: 'Bu e-posta artık iptal edilemez.',
};

interface FieldError {
  field: string;
  errors: string[];
}

export class ApiError extends Error {
  constructor(
    /** 0 when there was no answer at all. */
    readonly status: number,
    readonly code: ErrorCode | 'network',
    message: string,
    readonly details: unknown,
    readonly requestId: string | null,
  ) {
    super(message);
  }

  get fields(): FieldError[] {
    return this.code === 'validation_failed' && Array.isArray(this.details)
      ? (this.details as FieldError[])
      : [];
  }
}

/** One sentence for the user. Falls back to the text of the API, which names the exact cause. */
export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Beklenmeyen bir hata oluştu.';
  if (error.fields.length > 0) {
    return error.fields.map(({ field, errors }) => `${field}: ${errors.join(', ')}`).join(' · ');
  }
  return (error.code !== 'network' && MESSAGES[error.code]) || error.message;
}

type Params = Record<string, string | number | boolean | null | undefined>;

export const withQuery = (path: string, params: Params = {}) => {
  const entries = Object.entries(params).filter(([, value]) => value != null && value !== '');
  const query = new URLSearchParams(entries.map(([key, value]) => [key, String(value)]));
  return entries.length > 0 ? `${path}?${query.toString()}` : path;
};

/** Kept in memory only, so a script that reads the storage finds nothing. */
let accessToken: string | null = null;
let refreshing: Promise<Session> | null = null;

export const setAccessToken = (token: string | null) => {
  accessToken = token;
};

export interface Call {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

async function send(path: string, { method = 'GET', body, signal }: Call): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`/manage/v1${path}`, {
      method,
      headers: {
        ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      ...(signal && { signal }),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, 'network', 'Sunucuya ulaşılamadı. Bağlantını kontrol et.', null, null);
  }
  if (response.ok) return response;
  const parsed = (await response.json().catch(() => null)) as ErrorResponse | null;
  const { code, message, details, requestId } = parsed?.error ?? {
    code: 'service_unavailable' as const,
    message: 'Sunucu yanıt vermedi.',
  };
  throw new ApiError(response.status, code, message, details, requestId ?? null);
}

/** One refresh at a time, across tabs too: the cookie changes with every use. */
export function refreshSession(): Promise<Session> {
  const refresh = async (): Promise<Session> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const session = (await (await send('/auth/refresh', { method: 'POST' })).json()) as Session;
        setAccessToken(session.accessToken);
        return session;
      } catch (error) {
        const isConflict = error instanceof ApiError && error.code === 'refresh_conflict';
        if (!isConflict || attempt >= 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
  };
  refreshing ??= (
    'locks' in navigator ? navigator.locks.request('postrota-refresh', refresh) : refresh()
  ).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function callRaw(path: string, options: Call = {}): Promise<Response> {
  const used = accessToken;
  try {
    return await send(path, options);
  } catch (error) {
    const expired = error instanceof ApiError && error.code === 'unauthenticated' && used;
    if (!expired) throw error;
    if (accessToken === used) await refreshSession();
    return send(path, options);
  }
}

export async function call<T>(path: string, options: Call = {}): Promise<T> {
  const response = await callRaw(path, options);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

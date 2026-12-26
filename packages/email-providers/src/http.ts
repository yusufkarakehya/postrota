import { postPinned } from './post.js';
import { ProviderError, type ErrorCategory } from './types.js';

/** Failures that happen before a request can leave this machine. */
const NOT_SENT = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);
const isTlsError = (code: string) =>
  code.startsWith('ERR_TLS') ||
  code.startsWith('CERT_') ||
  code.includes('SELF_SIGNED') ||
  code.startsWith('UNABLE_TO_');

export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  timeoutMs: number;
  /** Set when a user chose the host, which then has to be public unless this is true. */
  allowPrivateNetwork?: boolean;
}

export interface HttpFailure {
  status: number;
  code: string;
  body: Record<string, unknown>;
}

export interface HttpResult {
  body: Record<string, unknown>;
  headers: Headers;
}

/** Sends one request, never retries or follows redirects. `classify` may refine 4xx answers. */
export async function requestJson(
  request: HttpRequest,
  classify: (failure: HttpFailure) => ErrorCategory | null,
): Promise<HttpResult> {
  let response: Response;
  let text: string;
  try {
    const { url, method, headers, body, timeoutMs, allowPrivateNetwork } = request;
    response =
      allowPrivateNetwork === undefined
        ? await fetch(url, {
            method,
            headers,
            ...(body !== undefined && { body }),
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutMs),
          })
        : await postPinned(url, { body: body ?? '', headers, timeoutMs, allowPrivateNetwork });
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    const {
      cause,
      code: own,
      name,
    } = error as Error & {
      cause?: { code?: unknown };
      code?: unknown;
    };
    const given = cause?.code ?? own;
    const code = typeof given === 'string' ? given : name;
    if (NOT_SENT.has(code) || isTlsError(code)) {
      throw new ProviderError('network_timeout', `Could not connect: ${code}`, code);
    }
    throw new ProviderError('unknown_outcome', `Connection lost during the request: ${code}`, code);
  }
  try {
    text = await response.text();
  } catch {
    // The status line already tells whether the request was accepted.
    text = '';
  }
  const body = parseObject(text);
  if (response.ok) return { body, headers: response.headers };

  const { status } = response;
  const message = findMessage(body) ?? `HTTP ${status}`;
  // AWS names its errors in a header.
  const given = body.code ?? body.name ?? response.headers.get('x-amzn-errortype')?.split(':')[0];
  const code = typeof given === 'string' || typeof given === 'number' ? String(given) : `${status}`;
  const retryAfter = Number(response.headers.get('retry-after'));
  throw new ProviderError(
    classify({ status, body, code }) ?? defaultCategory(status),
    message,
    code,
    retryAfter > 0 ? retryAfter : null,
  );
}

/** Providers put the explanation in different places. */
export function findMessage(body: Record<string, unknown>): string | null {
  const { message, Message, ErrorMessage, error, errors } = body;
  const first: unknown = Array.isArray(errors) ? errors[0] : null;
  const candidates = [message, Message, ErrorMessage, error, first, asRecord(first).message];
  return candidates.map(stringOrNull).find((text) => text !== null) ?? null;
}

export const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};

export const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function defaultCategory(status: number): ErrorCategory {
  if (status === 401 || status === 403) return 'authentication';
  if (status === 429) return 'rate_limit';
  if (status === 503) return 'provider_unavailable';
  // 500, 502 and 504 can come after the provider has already queued the email.
  if (status >= 500) return 'unknown_outcome';
  return 'permanent';
}

function parseObject(text: string): Record<string, unknown> {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return {};
  }
}

export const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

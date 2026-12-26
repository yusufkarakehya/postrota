import { randomUUID } from 'node:crypto';
import { EmailApiError, EmailConnectionError } from './errors.js';
import type {
  Attachment,
  BatchResult,
  Email,
  ListEmailsOptions,
  Page,
  PushTemplateOptions,
  RequestOptions,
  SendEmailOptions,
  SentEmail,
  Template,
} from './types.js';

export interface EmailClientOptions {
  /** Starts with `prt_`. Belongs on a server, never in a browser or a mobile app. */
  apiKey: string | undefined;
  /** Address of the Postrota API, e.g. `https://mail-api.example.com`. */
  baseUrl: string | undefined;
  /** For one attempt. Default 15 seconds. */
  timeoutMs?: number;
  /** Extra attempts after a failure that may pass. Default 2. */
  maxRetries?: number;
}

const MAX_DELAY_MS = 30_000;
/** Errors that say nothing about the request itself. */
const RETRYABLE = new Set([500, 502, 503, 504]);

interface ApiRequest {
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal | undefined;
  /** False when a second attempt could repeat a change. */
  canRetry?: boolean;
}

export class EmailClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  readonly templates = {
    list: (options: { limit?: number; cursor?: string } = {}): Promise<Page<Template>> =>
      this.request({ method: 'GET', path: `/v1/templates${query(options)}` }),
    get: (key: string): Promise<Template> =>
      this.request({ method: 'GET', path: `/v1/templates/${encodeURIComponent(key)}` }),
    /** Creates the template, or stores the content as its next version. */
    push: (template: PushTemplateOptions): Promise<Template> =>
      this.request({ method: 'POST', path: '/v1/templates', body: template, canRetry: false }),
  };

  constructor({ apiKey, baseUrl, timeoutMs = 15_000, maxRetries = 2 }: EmailClientOptions) {
    if ('document' in globalThis) {
      throw new Error('EmailClient must run on a server: a browser would reveal the API key');
    }
    if (!apiKey) throw new Error('EmailClient needs an apiKey');
    if (!baseUrl || !URL.canParse(baseUrl)) throw new Error('EmailClient needs a valid baseUrl');
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
  }

  /** Resolves when Postrota has stored the email. Sending happens afterwards; see `get`. */
  send(email: SendEmailOptions, options: RequestOptions = {}): Promise<SentEmail> {
    return this.request({
      method: 'POST',
      path: '/v1/emails',
      body: toBody(email),
      idempotencyKey: options.idempotencyKey ?? randomUUID(),
      signal: options.signal,
    });
  }

  /** At most 100 emails. A refused email does not stop the others, so look at every result. */
  async sendBatch(
    emails: SendEmailOptions[],
    options: RequestOptions = {},
  ): Promise<BatchResult[]> {
    const { data } = await this.request<{ data: BatchResult[] }>({
      method: 'POST',
      path: '/v1/emails/batch',
      body: { emails: emails.map(toBody) },
      idempotencyKey: options.idempotencyKey ?? randomUUID(),
      signal: options.signal,
    });
    return data;
  }

  get(id: string): Promise<Email> {
    return this.request({ method: 'GET', path: `/v1/emails/${encodeURIComponent(id)}` });
  }

  list(options: ListEmailsOptions = {}): Promise<Page<Email>> {
    const { signal, ...filters } = options;
    return this.request({ method: 'GET', path: `/v1/emails${query(filters)}`, signal });
  }

  async *listAll(options: Omit<ListEmailsOptions, 'cursor'> = {}): AsyncGenerator<Email> {
    const pageOptions: ListEmailsOptions = { ...options };
    while (true) {
      pageOptions.signal?.throwIfAborted();
      const { data, nextCursor } = await this.list(pageOptions);
      for (const email of data) {
        pageOptions.signal?.throwIfAborted();
        yield email;
      }
      if (nextCursor === null) return;
      pageOptions.cursor = nextCursor;
    }
  }

  /** Works only while the email is still waiting. */
  cancel(id: string): Promise<SentEmail> {
    const path = `/v1/emails/${encodeURIComponent(id)}/cancel`;
    return this.request({ method: 'POST', path, canRetry: false });
  }

  private async request<T>(request: ApiRequest): Promise<T> {
    const { canRetry = true, signal } = request;
    for (let attempt = 0; ; attempt++) {
      let failure: EmailApiError | EmailConnectionError;
      try {
        return await this.attempt<T>(request);
      } catch (error) {
        if (!(error instanceof EmailApiError || error instanceof EmailConnectionError)) throw error;
        failure = error;
      }
      if (!canRetry || attempt >= this.maxRetries || !mayPass(failure)) throw failure;
      const wait =
        (failure instanceof EmailApiError ? failure.retryAfterSeconds : null) ?? 0.5 * 2 ** attempt;
      // Waiting longer than this belongs in the queue of the application.
      if (wait * 1000 > MAX_DELAY_MS) throw failure;
      await sleep(wait * 1000 * (1 + Math.random() * 0.25), signal);
    }
  }

  private async attempt<T>({ method, path, body, idempotencyKey, signal }: ApiRequest): Promise<T> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await fetch(this.baseUrl + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        // A redirect would send the key to another address.
        redirect: 'error',
      });
      text = await response.text();
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      const reason = timeout.aborted
        ? `no answer within ${this.timeoutMs} ms`
        : 'connection failed';
      throw new EmailConnectionError(`Postrota could not be reached: ${reason}`, { cause: error });
    }
    const parsed = parse(text);
    if (response.ok && parsed !== null) return parsed as T;
    const { code, message, details, requestId } = (parsed?.error ?? {}) as Record<string, unknown>;
    const retryAfter = Number(response.headers.get('retry-after') ?? NaN);
    throw new EmailApiError(
      typeof message === 'string' ? message : `Postrota answered with HTTP ${response.status}`,
      typeof code === 'string' ? code : 'unexpected_response',
      response.status,
      details,
      typeof requestId === 'string' ? requestId : null,
      Number.isFinite(retryAfter) ? retryAfter : null,
    );
  }
}

const mayPass = (error: EmailApiError | EmailConnectionError) =>
  error instanceof EmailConnectionError ||
  RETRYABLE.has(error.status) ||
  error.code === 'rate_limited';

function parse(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const toBody = ({ attachments, scheduledAt, ...email }: SendEmailOptions) => ({
  ...email,
  ...(scheduledAt && { scheduledAt: new Date(scheduledAt).toISOString() }),
  ...(attachments && { attachments: attachments.map(toFile) }),
});

const toFile = ({ content, ...file }: Attachment) => ({
  ...file,
  content: typeof content === 'string' ? content : Buffer.from(content).toString('base64'),
});

function query(options: Record<string, string | number | undefined>): string {
  const entries = Object.entries(options).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return '';
  return `?${new URLSearchParams(entries.map(([key, value]): [string, string] => [key, String(value)])).toString()}`;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', stop);
      resolve();
    }
    function stop() {
      clearTimeout(timer);
      reject(signal!.reason as Error);
    }
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

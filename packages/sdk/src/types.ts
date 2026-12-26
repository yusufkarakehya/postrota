export type EmailStatus =
  | 'queued'
  | 'scheduled'
  | 'processing'
  | 'accepted'
  | 'deferred'
  | 'delivered'
  | 'bounced'
  | 'failed'
  | 'rejected'
  | 'complained'
  | 'cancelled'
  | 'unknown';

export type EmailPriority = 'high' | 'normal' | 'bulk';

export interface Attachment {
  filename: string;
  contentType: string;
  /** Raw bytes, or a string that is already Base64. */
  content: Uint8Array | string;
  /** For images shown in the HTML with `<img src="cid:...">`. */
  contentId?: string;
}

interface CommonOptions {
  /** `noreply@example.com` or `Example <noreply@example.com>`. */
  from: string;
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  replyTo?: string | string[];
  headers?: Record<string, string>;
  tags?: { name: string; value: string }[];
  metadata?: Record<string, unknown>;
  priority?: EmailPriority;
  /** Marketing emails have exactly one recipient and get an unsubscribe link. */
  category?: 'transactional' | 'marketing';
  attachments?: Attachment[];
  /** At most 30 days ahead. */
  scheduledAt?: Date | string;
  /** Sends only through this provider. */
  providerId?: string;
}

interface Content {
  subject: string;
  html?: string;
  text?: string;
  template?: never;
}

interface TemplateContent {
  template: { key: string; locale?: string; data?: Record<string, unknown> };
  subject?: never;
  html?: never;
  text?: never;
}

export type SendEmailOptions = CommonOptions & (Content | TemplateContent);

export interface RequestOptions {
  /**
   * The same key never sends a second email. Pass one that belongs to the event, e.g.
   * `order-42-confirmation`. Without it every call gets a random key, which only protects the
   * retries of that call.
   */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface SentEmail {
  id: string;
  status: EmailStatus;
}

export interface EmailErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

/** One entry per email of the batch, in the same order. */
export type BatchResult = SentEmail | { error: EmailErrorBody };

export interface Email extends SentEmail {
  subject: string;
  to: string[];
  cc: string[];
  bcc: string[];
  priority: EmailPriority;
  attemptCount: number;
  lastErrorMessage: string | null;
  scheduledAt: string | null;
  acceptedAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

export interface ListEmailsOptions {
  signal?: AbortSignal;
  limit?: number;
  cursor?: string;
  status?: EmailStatus;
  to?: string;
}

export interface TemplateVersion {
  id: string;
  locale: string;
  version: number;
  status: 'draft' | 'published';
}

export interface Template {
  id: string;
  key: string;
  name: string;
  defaultLocale: string;
  versions: TemplateVersion[];
}

export interface PushTemplateOptions {
  key: string;
  /** Needed for a new template. */
  name?: string;
  locale?: string;
  subject: string;
  html: string;
  text?: string;
  sampleData?: Record<string, unknown>;
  publish?: boolean;
}

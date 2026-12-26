import type { MailboxPosition, MailboxResult } from './mailbox.js';

export interface EmailAddress {
  email: string;
  name?: string;
}

export interface EmailMessage {
  /** RFC 5322 Message-ID without angle brackets. Not every provider lets us set it. */
  messageId: string;
  /** Stable across attempts of one email. Used by providers that deduplicate requests. */
  idempotencyKey: string;
  from: EmailAddress;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  subject: string;
  html?: string;
  text?: string;
  headers: Record<string, string>;
  attachments?: EmailFile[];
}

export interface EmailFile {
  filename: string;
  contentType: string;
  /** Set for images that the HTML shows with `cid:`. */
  contentId: string | null;
  content: Buffer;
}

export interface EmailSendResult {
  providerMessageId: string | null;
  /** Recipients the provider refused although it accepted the email for the others. */
  rejectedRecipients: string[];
}

export interface ProviderCapabilities {
  api: 'https' | 'smtp';
  /** Repeating a request with the same idempotency key cannot send a second email. */
  idempotent: boolean;
  attachments: boolean;
}

export interface DnsRecord {
  type: string;
  name: string;
  value: string;
  priority?: number;
}

export interface ProviderDomain {
  status: 'verified' | 'pending' | 'failed';
  records: DnsRecord[];
}

export interface RemoteQuota {
  period: 'day' | 'month' | 'plan';
  limit: number | null;
  remaining: number;
}

export type { MailboxPosition, MailboxResult } from './mailbox.js';

/** What happened to an email, in the same words for every provider. */
export interface ProviderEvent {
  type:
    | 'accepted'
    | 'delivered'
    | 'deferred'
    | 'bounced'
    | 'failed'
    | 'opened'
    | 'clicked'
    | 'complained';
  providerMessageId: string | null;
  /** Our own id, when the provider returns the data we attached to the email. */
  emailId: string | null;
  /** The provider's id of the event itself, when it has one. */
  eventId: string | null;
  recipient: string | null;
  occurredAt: string;
  /** For bounces: the address will never work. */
  permanent: boolean;
  reason: string | null;
}

export interface WebhookRequest {
  /** Lower-case names. */
  headers: Record<string, string | undefined>;
  /** The exact bytes that were received, because signatures cover those. */
  body: string;
}

export interface ProviderWebhook {
  /** `generated`: Postrota makes the secret. `provided`: it comes from the provider's dashboard. */
  secret: 'generated' | 'provided';
  /** Throws InvalidWebhookError unless the request proves that the provider sent it. */
  receive: (request: WebhookRequest, secret: string) => ProviderEvent[] | Promise<ProviderEvent[]>;
}

export class InvalidWebhookError extends Error {}

export interface EmailProvider {
  send(message: EmailMessage): Promise<EmailSendResult>;
  /** Resolves "unsupported" when the provider offers no side-effect-free check. */
  verifyConnection(): Promise<'ok' | 'unsupported'>;
  /** What the provider itself says is left. Only where its API tells. */
  getQuota?(): Promise<RemoteQuota | null>;
  /** Looks for returned emails that arrived in a mailbox since the last call. */
  readBounces?(position: MailboxPosition | null): Promise<MailboxResult>;
  /** Null when the domain is not set up at the provider. */
  getDomain?(name: string): Promise<ProviderDomain | null>;
}

/** Same values as the EmailErrorCategory enum in the database. */
export type ErrorCategory =
  | 'authentication'
  | 'invalid_recipient'
  | 'rate_limit'
  | 'quota_exceeded'
  | 'network_timeout'
  | 'provider_unavailable'
  | 'invalid_sender'
  | 'domain_verification'
  | 'temporary'
  | 'permanent'
  | 'unknown_outcome';

/**
 * Every category except `unknown_outcome` promises that the provider did not take the email.
 * When in doubt an adapter must report `unknown_outcome`: a wrong promise sends duplicates.
 */
export class ProviderError extends Error {
  constructor(
    readonly category: ErrorCategory,
    message: string,
    readonly code: string | null = null,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message.slice(0, 500));
    this.name = 'ProviderError';
  }
}

export interface ProviderOptions {
  /** Lets SMTP reach private addresses. For local development and self-hosted relays. */
  allowPrivateNetwork: boolean;
  timeoutMs: number;
  /** The fake provider drops emails silently, so production must refuse it. */
  allowFake: boolean;
}

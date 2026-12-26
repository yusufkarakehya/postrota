import {
  findSuppressed,
  loadQuotaStates,
  type Database,
  type Email,
  type EmailAttempt,
  type QuotaState,
  type Tx,
} from '@postrota/database';
import {
  ProviderError,
  providerDefinition,
  type EmailMessage,
  type EmailSendResult,
  type OpenProvider,
} from '@postrota/email-providers';
import {
  attachmentContext,
  DISMISSED,
  openContent,
  type EmailContent,
  type Keyring,
} from '@postrota/shared';
import type { Logger } from 'pino';
import type { Config } from './config.js';
import { recordEvent } from './events.js';
import { admit, blockedUntil, recordProviderFailure, recordSuccess } from './health.js';
import { failSpan, SpanKind, startSpan } from '@postrota/shared/tracing';
import { attemptDuration, attemptsTotal } from './metrics.js';
import type { QuotaService } from './quota.js';
import { findRoute, findStop, rank, type RoutedProvider } from './routing.js';

/** Resend forgets idempotency keys after 24 hours. Stop repeating well before that. */
const IDEMPOTENCY_WINDOW_MS = 20 * 60 * 60 * 1000;
/** Tolerates clock differences between the database and this process. */
const CLOCK_SKEW_MS = 5000;
const WAITING = ['queued', 'scheduled', 'deferred'] as const;

type Attachment = NonNullable<EmailMessage['attachments']>[number];

interface Claim {
  email: Email;
  content: EmailContent;
  attachments: Attachment[];
  attempt: EmailAttempt;
  provider: RoutedProvider;
  quota: QuotaState;
  units: number;
  waitMs: number;
  /** Another usable provider has been tried less often, so switching needs no pause. */
  canSwitch: boolean;
  /** An earlier attempt may have been sent. Only that provider can repeat it safely. */
  uncertainSince: Date | null;
}

/** An idempotent provider may be asked again, everything else needs a human. */
export const canRepeat = (type: string, firstTriedAt: Date): boolean =>
  providerDefinition(type).capabilities.idempotent &&
  Date.now() - firstTriedAt.getTime() < IDEMPOTENCY_WINDOW_MS;

export function retryDelaySeconds(
  attempt: number,
  config: Pick<Config, 'RETRY_BASE_SECONDS' | 'RETRY_MAX_SECONDS'>,
  random = Math.random(),
): number {
  const full = Math.min(config.RETRY_MAX_SECONDS, config.RETRY_BASE_SECONDS * 2 ** (attempt - 1));
  return full / 2 + (full / 2) * random;
}

/** How often an email of a paused project looks whether it may go. */
const PAUSED_RETRY_SECONDS = 5 * 60;

export async function deferEmail(
  tx: Tx,
  email: Pick<Email, 'id' | 'organizationId' | 'priority'>,
  dueAt: Date,
): Promise<void> {
  await tx.email.update({
    where: { id: email.id },
    data: { status: 'deferred', nextActionAt: dueAt },
  });
  await tx.outboxEvent.create({
    data: {
      organizationId: email.organizationId,
      type: 'email.process',
      aggregateId: email.id,
      payload: { priority: email.priority, dueAt: dueAt.getTime() },
      availableAt: dueAt,
    },
  });
}

const after = (seconds: number) => new Date(Date.now() + seconds * 1000);

export class EmailProcessor {
  constructor(
    private readonly db: Database,
    private readonly open: OpenProvider,
    private readonly quota: QuotaService,
    private readonly keyring: Keyring,
    private readonly config: Config,
    private readonly logger: Logger,
  ) {}

  /** Safe to call any number of times: only an email that is due and unclaimed is sent. */
  async process(
    organizationId: string,
    emailId: string,
  ): Promise<ProviderError | 'accepted' | null> {
    const claim = await this.claim(organizationId, emailId);
    if (!claim) return null;
    const { attempt, provider, waitMs } = claim;
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    const span = startSpan('send email', SpanKind.CLIENT, {
      'postrota.email_id': emailId,
      'postrota.attempt': attempt.number,
      'postrota.provider_type': provider.type,
    });
    const startedAt = performance.now();
    const outcome = await this.send(claim);
    const durationMs = Math.round(performance.now() - startedAt);
    const failed = outcome instanceof ProviderError;
    if (failed) failSpan(span, new Error(outcome.category));
    span.end();

    if (failed) await this.recordFailure(claim, outcome, durationMs);
    else await this.recordAccepted(claim, outcome, durationMs);
    attemptsTotal.inc({ provider: provider.type, outcome: failed ? outcome.category : 'accepted' });
    attemptDuration.observe({ provider: provider.type }, durationMs / 1000);
    this.logger.info(
      {
        emailId,
        attempt: attempt.number,
        providerId: provider.id,
        providerType: provider.type,
        outcome: failed ? outcome.category : 'accepted',
        durationMs,
      },
      'Email attempt finished',
    );
    return failed ? outcome : 'accepted';
  }

  /** Commits the attempt before anything is sent, so a crash cannot hide a possible delivery. */
  private async claim(organizationId: string, emailId: string): Promise<Claim | null> {
    let undo: (() => Promise<void>) | null = null;
    try {
      return await this.db.withTenant(organizationId, async (tx) => {
        const now = new Date();
        const due = { lte: new Date(now.getTime() + CLOCK_SKEW_MS) };
        const { count } = await tx.email.updateMany({
          where: { id: emailId, status: { in: [...WAITING] }, nextActionAt: due },
          data: { status: 'processing', nextActionAt: this.leaseEnd() },
        });
        if (count === 0) return null;
        const email = await tx.email.findUniqueOrThrow({ where: { id: emailId } });
        const attempts = await tx.emailAttempt.findMany({
          where: { emailId },
          orderBy: { number: 'asc' },
          include: { provider: { select: { type: true } } },
        });
        const uncertain = attempts.find(
          ({ errorCategory, errorCode }) =>
            errorCategory === 'unknown_outcome' && errorCode !== DISMISSED,
        );
        if (
          uncertain &&
          !(uncertain.provider && canRepeat(uncertain.provider.type, uncertain.startedAt))
        ) {
          return this.giveUp(
            tx,
            email,
            'unknown',
            'unknown_outcome',
            'The email may have been sent',
          );
        }
        const suppressed = uncertain ? [] : await findSuppressed(tx, email);
        if (suppressed.length > 0) {
          const message = `On the suppression list: ${suppressed.join(', ')}`;
          return this.giveUp(tx, email, 'rejected', 'invalid_recipient', message);
        }

        const stop = await findStop(tx, email);
        if (stop) {
          const retryAt = after(PAUSED_RETRY_SECONDS);
          if (stop === 'paused' && retryAt < this.deadline(email)) {
            await deferEmail(tx, email, retryAt);
            return null;
          }
          const message = stop === 'paused' ? 'The project was paused for too long' : stop;
          return uncertain
            ? this.giveUp(tx, email, 'unknown', 'unknown_outcome', message)
            : this.giveUp(tx, email, 'failed', 'permanent', message);
        }

        const route = await findRoute(tx, email);
        // Throws when a key is missing. The email then waits until the key is back.
        const content = openContent(this.keyring, email);
        if (!content) {
          const message = 'The content of this email has been deleted';
          return uncertain
            ? this.giveUp(tx, email, 'unknown', 'unknown_outcome', message)
            : this.giveUp(tx, email, 'failed', 'permanent', message);
        }
        const files = await tx.emailAttachment.findMany({ where: { emailId } });
        const attachments = files.map(
          ({ filename, contentType, contentId, keyVersion, content: ciphertext }) => ({
            filename,
            contentType,
            contentId,
            content: this.keyring.decryptBytes(
              { keyVersion, ciphertext },
              attachmentContext(email.messageId),
            ),
          }),
        );
        const usable = route.providers.filter(
          ({ id, type }) =>
            (!uncertain || id === uncertain.providerId) &&
            (attachments.length === 0 || providerDefinition(type).capabilities.attachments),
        );
        const quotas = await loadQuotaStates(tx, usable, route.allowPaid, now);
        const providers = usable.filter(({ id }) => quotas.get(id)?.limits);
        if (providers.length === 0) {
          if (uncertain) {
            const message = 'The provider that may have sent this email is no longer available';
            return this.giveUp(tx, email, 'unknown', 'unknown_outcome', message);
          }
          const message =
            usable.length > 0
              ? 'Only paid sending is left, and this project does not allow it'
              : 'No enabled provider is allowed to send this email';
          return this.giveUp(tx, email, 'failed', 'permanent', message);
        }

        const uses = (id: string) => attempts.filter(({ providerId }) => providerId === id).length;
        const rotates = route.strategy.endsWith('round_robin') && attempts.length === 0;
        const turn = rotates ? await this.quota.nextTurn(email.projectId) : 0;
        const ordered = rank(route.strategy, providers, quotas, turn).sort(
          (a, b) => uses(a.id) - uses(b.id),
        );
        const units = email.to.length + email.cc.length + email.bcc.length;
        const retryTimes: Date[] = [];
        const lease = this.config.SEND_TIMEOUT_SECONDS * 4;

        for (const [index, provider] of ordered.entries()) {
          const blocked = blockedUntil(provider.health, now);
          if (blocked) {
            retryTimes.push(blocked);
            continue;
          }
          const quota = quotas.get(provider.id)!;
          const reservation = await this.quota.reserve(provider.id, quota, units, now);
          if (!reservation.ok) {
            retryTimes.push(reservation.retryAt);
            continue;
          }
          undo = () => this.quota.release(provider.id, quota, units);
          if (!(await admit(tx, provider.id, provider.health, now, lease))) {
            await undo();
            undo = null;
            retryTimes.push(after(30));
            continue;
          }
          const number = (attempts.at(-1)?.number ?? 0) + 1;
          await tx.email.update({
            where: { id: emailId },
            // Counted from now, so a slow claim cannot shorten the lease.
            data: { attemptCount: number, nextActionAt: this.leaseEnd() },
          });
          const attempt = await tx.emailAttempt.create({
            data: { organizationId, emailId, providerId: provider.id, number },
          });
          await this.quota.count(tx, provider, quota, units);
          const canSwitch = ordered.some(
            (other, position) =>
              position !== index &&
              uses(other.id) <= uses(provider.id) &&
              !blockedUntil(other.health, now),
          );
          return {
            email,
            content,
            attachments,
            attempt,
            provider,
            quota,
            units,
            waitMs: reservation.waitMs,
            canSwitch,
            uncertainSince: uncertain?.startedAt ?? null,
          };
        }

        const retryAt = new Date(Math.min(...retryTimes.map((time) => time.getTime())));
        if (retryAt > this.deadline(email)) {
          const message = 'Every provider is out of quota or unavailable for too long';
          return uncertain
            ? this.giveUp(tx, email, 'unknown', 'unknown_outcome', message)
            : this.giveUp(tx, email, 'failed', 'quota_exceeded', message);
        }
        await deferEmail(tx, email, retryAt);
        return null;
      });
    } catch (error) {
      await (undo as (() => Promise<void>) | null)?.().catch(() => undefined);
      throw error;
    }
  }

  private leaseEnd = () => after(this.config.SEND_TIMEOUT_SECONDS * 4);

  private deadline({ scheduledAt, createdAt }: Email): Date {
    const base = scheduledAt ?? createdAt;
    return new Date(base.getTime() + this.config.MAX_QUEUE_HOURS * 60 * 60 * 1000);
  }

  private async giveUp(
    tx: Tx,
    email: Email,
    status: 'failed' | 'rejected' | 'unknown',
    lastErrorCategory: 'permanent' | 'quota_exceeded' | 'invalid_recipient' | 'unknown_outcome',
    lastErrorMessage: string,
  ): Promise<null> {
    await tx.email.update({
      where: { id: email.id },
      data: { status, nextActionAt: null, lastErrorCategory, lastErrorMessage },
    });
    if (status !== 'unknown') {
      // The number of attempts keeps the key unique when someone retries the email by hand.
      const dedupeKey = `${email.id}:gave-up:${email.attemptCount}:${email.updatedAt.getTime()}`;
      const data = { reason: lastErrorMessage };
      await recordEvent(tx, email, { type: 'failed', dedupeKey, data });
    }
    return null;
  }

  private async send({
    provider,
    email,
    content,
    attachments,
  }: Claim): Promise<EmailSendResult | ProviderError> {
    let adapter;
    try {
      adapter = this.open(provider);
    } catch (error) {
      this.logger.error({ err: error, providerId: provider.id }, 'Provider cannot be opened');
      return new ProviderError('authentication', 'Provider settings are unusable', 'configuration');
    }
    const message: EmailMessage = {
      messageId: email.messageId,
      idempotencyKey: email.id,
      from: { email: email.fromEmail, ...(email.fromName && { name: email.fromName }) },
      to: email.to,
      cc: email.cc,
      bcc: email.bcc,
      replyTo: email.replyTo,
      subject: email.subject,
      ...(content.html !== null && { html: content.html }),
      ...(content.text !== null && { text: content.text }),
      headers: content.headers,
      ...(attachments.length > 0 && { attachments }),
    };
    try {
      return await adapter.send(message);
    } catch (error) {
      if (error instanceof ProviderError) return error;
      this.logger.error({ err: error, emailId: email.id }, 'Adapter threw an unexpected error');
      return new ProviderError('unknown_outcome', 'Unexpected error while sending');
    }
  }

  private recordAccepted(
    { email, attempt, provider }: Claim,
    { providerMessageId, rejectedRecipients }: EmailSendResult,
    durationMs: number,
  ): Promise<void> {
    return this.db.withTenant(email.organizationId, async (tx) => {
      const now = new Date();
      await tx.emailAttempt.update({
        where: { id: attempt.id },
        data: {
          status: 'accepted',
          providerMessageId,
          durationMs,
          finishedAt: now,
          errorCategory: null,
          errorCode: null,
          errorMessage: null,
        },
      });
      // Also settles an email that was given up as unknown while this answer was on its way.
      await tx.email.updateMany({
        where: { id: email.id, status: { in: ['processing', 'deferred', 'unknown'] } },
        data: {
          status: 'accepted',
          acceptedAt: now,
          nextActionAt: null,
          lastErrorCategory: null,
          lastErrorMessage: null,
        },
      });
      await recordEvent(tx, email, { type: 'accepted', dedupeKey: `${attempt.id}:accepted` });
      for (const recipient of rejectedRecipients) {
        const dedupeKey = `${attempt.id}:bounced:${recipient}`;
        await recordEvent(tx, email, { type: 'bounced', dedupeKey, recipient });
      }
      await recordSuccess(tx, provider.id, now);
    });
  }

  private async recordFailure(
    claim: Claim,
    error: ProviderError,
    durationMs: number,
  ): Promise<void> {
    const { email, attempt, provider, quota, units, canSwitch, uncertainSince } = claim;
    const { category, code, message, retryAfterSeconds } = error;
    // Nothing reached the provider, or the provider is known not to count refused emails.
    const refund =
      category === 'network_timeout' || (quota.refundOnFailure && category !== 'unknown_outcome');

    await this.db.withTenant(email.organizationId, async (tx) => {
      // Same lock order as everywhere else: first the email, then its provider.
      await tx.$queryRaw`SELECT 1 FROM emails WHERE id = ${email.id}::uuid FOR UPDATE`;
      await recordProviderFailure(tx, provider, error, this.config);
      if (refund) await this.quota.count(tx, provider, quota, -units);
      const { count } = await tx.emailAttempt.updateMany({
        where: { id: attempt.id, status: 'started' },
        data: {
          status: category === 'unknown_outcome' ? 'unknown' : 'failed',
          errorCategory: category,
          errorCode: code,
          errorMessage: message,
          durationMs,
          finishedAt: new Date(),
        },
      });
      // Recovery already gave up on this attempt and decided what happens next.
      if (count === 0) return;
      await tx.email.update({
        where: { id: email.id },
        data: { lastErrorCategory: category, lastErrorMessage: message },
      });

      const retryAt = after(
        Math.max(
          retryDelaySeconds(attempt.number, this.config),
          Math.min(retryAfterSeconds ?? 0, this.config.RETRY_MAX_SECONDS),
        ),
      );
      const mayRetry = attempt.number < this.config.MAX_ATTEMPTS && retryAt < this.deadline(email);
      const finish = async (status: 'unknown' | 'rejected' | 'failed') => {
        await tx.email.update({ where: { id: email.id }, data: { status, nextActionAt: null } });
        if (status !== 'unknown') {
          const dedupeKey = `${attempt.id}:failed`;
          await recordEvent(tx, email, { type: 'failed', dedupeKey, data: { reason: message } });
        }
      };

      // Even a clear refusal now says nothing about the earlier attempt that may have been sent.
      if (category === 'unknown_outcome' || uncertainSince) {
        const since = uncertainSince ?? attempt.startedAt;
        if (mayRetry && canRepeat(provider.type, since)) await deferEmail(tx, email, retryAt);
        else await finish('unknown');
        return;
      }
      if (category === 'invalid_recipient') return finish('rejected');
      if (category === 'permanent' || !mayRetry) return finish('failed');
      await deferEmail(tx, email, canSwitch ? new Date() : retryAt);
      await recordEvent(tx, email, {
        type: 'deferred',
        dedupeKey: `${attempt.id}:deferred`,
        data: { reason: message },
      });
    });
    if (refund) await this.quota.release(provider.id, quota, units);
  }
}

import type { ProviderHealth, Tx } from '@postrota/database';
import type { ErrorCategory, ProviderError } from '@postrota/email-providers';
import type { Config } from './config.js';

const MAX_OPEN_SECONDS = 60 * 60;
const SUCCESS_RESOLUTION_MS = 10_000;

/** Failures that say something about the provider rather than about one email. */
const FAULTS: ReadonlySet<ErrorCategory> = new Set([
  'authentication',
  'network_timeout',
  'provider_unavailable',
  'temporary',
  'unknown_outcome',
]);

type Circuit = Pick<ProviderHealth, 'circuitState' | 'openedUntil'> | null;

/** When the provider may be used again, or null when it may be used now. */
export const blockedUntil = (health: Circuit, now: Date): Date | null =>
  health && health.circuitState !== 'closed' && health.openedUntil && health.openedUntil > now
    ? health.openedUntil
    : null;

/** After the pause one email may test the provider. Returns false when another one already does. */
export async function admit(
  tx: Tx,
  providerId: string,
  health: Circuit,
  now: Date,
  leaseSeconds: number,
): Promise<boolean> {
  if (!health || health.circuitState === 'closed') return true;
  const { count } = await tx.providerHealth.updateMany({
    where: { providerId, circuitState: { not: 'closed' }, openedUntil: { lte: now } },
    data: {
      circuitState: 'half_open',
      openedUntil: new Date(now.getTime() + leaseSeconds * 1000),
    },
  });
  return count === 1;
}

/** How long to pause after this failure, or null to keep using the provider. */
export function pauseSeconds(
  { category, retryAfterSeconds }: Pick<ProviderError, 'category' | 'retryAfterSeconds'>,
  consecutiveFailures: number,
  config: Pick<Config, 'CIRCUIT_FAILURE_THRESHOLD' | 'CIRCUIT_OPEN_SECONDS'>,
): number | null {
  const cap = (seconds: number) => Math.min(MAX_OPEN_SECONDS, seconds);
  if (category === 'rate_limit') return cap(retryAfterSeconds ?? 30);
  if (category === 'quota_exceeded') return cap(retryAfterSeconds ?? MAX_OPEN_SECONDS);
  if (!FAULTS.has(category)) return null;
  // Wrong credentials do not fix themselves, so waiting for more failures is pointless.
  const threshold = category === 'authentication' ? 1 : config.CIRCUIT_FAILURE_THRESHOLD;
  if (consecutiveFailures < threshold) return null;
  return cap(config.CIRCUIT_OPEN_SECONDS * 2 ** Math.min(10, consecutiveFailures - threshold));
}

export async function recordSuccess(tx: Tx, providerId: string, now = new Date()): Promise<void> {
  // Skipped while nothing changes: one row per provider would otherwise serialize all workers.
  await tx.providerHealth.updateMany({
    where: {
      providerId,
      OR: [
        { circuitState: { not: 'closed' } },
        { consecutiveFailures: { gt: 0 } },
        { lastSuccessAt: null },
        { lastSuccessAt: { lt: new Date(now.getTime() - SUCCESS_RESOLUTION_MS) } },
      ],
    },
    data: { circuitState: 'closed', consecutiveFailures: 0, openedUntil: null, lastSuccessAt: now },
  });
}

export async function recordProviderFailure(
  tx: Tx,
  provider: { id: string; organizationId: string },
  error: ProviderError,
  config: Config,
  now = new Date(),
): Promise<void> {
  const details = {
    lastErrorAt: now,
    lastErrorCode: error.code ?? error.category,
    lastErrorMessage: error.message,
  };
  const isFault = FAULTS.has(error.category);
  const health = await tx.providerHealth.upsert({
    where: { providerId: provider.id },
    create: {
      providerId: provider.id,
      organizationId: provider.organizationId,
      consecutiveFailures: isFault ? 1 : 0,
      ...details,
    },
    update: { ...details, ...(isFault && { consecutiveFailures: { increment: 1 } }) },
  });
  const pause = pauseSeconds(error, health.consecutiveFailures, config);
  if (pause !== null) {
    await tx.providerHealth.update({
      where: { providerId: provider.id },
      data: { circuitState: 'open', openedUntil: new Date(now.getTime() + pause * 1000) },
    });
  } else if (health.circuitState === 'half_open') {
    // The provider answered the test, even though it refused this particular email.
    const closes = !isFault;
    await tx.providerHealth.update({
      where: { providerId: provider.id },
      data: closes
        ? { circuitState: 'closed', consecutiveFailures: 0, openedUntil: null }
        : {
            circuitState: 'open',
            openedUntil: new Date(now.getTime() + config.CIRCUIT_OPEN_SECONDS * 1000),
          },
    });
  }
}

import {
  domainOf,
  type Email,
  type Prisma,
  type QuotaState,
  type RoutingStrategy,
  type Tx,
} from '@postrota/database';

export const PROVIDER_INCLUDE = { credential: true, quota: true, health: true } as const;
export type RoutedProvider = Prisma.ProviderGetPayload<{ include: typeof PROVIDER_INCLUDE }>;

export interface Route {
  strategy: RoutingStrategy;
  allowPaid: boolean;
  /** Every provider that may send this email, before looking at quota and health. */
  providers: RoutedProvider[];
}

/**
 * Finds who may send. The most specific rule wins: domain and project, domain, project,
 * organization, and finally the settings of the project itself.
 */
export async function findRoute(tx: Tx, email: Email): Promise<Route> {
  const domainName = domainOf(email.fromEmail);
  const project = await tx.project.findUniqueOrThrow({ where: { id: email.projectId } });
  const providers = await tx.provider.findMany({
    where: {
      enabled: true,
      ...(email.requestedProviderId && { id: email.requestedProviderId }),
      projects: { some: { projectId: email.projectId } },
      verifications: {
        some: { status: 'verified', domain: { name: domainName, verifiedAt: { not: null } } },
      },
    },
    include: PROVIDER_INCLUDE,
    orderBy: { id: 'asc' },
  });
  const rules = await tx.routingRule.findMany({
    where: {
      enabled: true,
      AND: [
        { OR: [{ projectId: null }, { projectId: email.projectId }] },
        { OR: [{ domainId: null }, { domain: { name: domainName } }] },
      ],
    },
    include: { providers: true },
    orderBy: { id: 'asc' },
  });
  const specificity = (rule: (typeof rules)[number]) =>
    (rule.domainId ? 2 : 0) + (rule.projectId ? 1 : 0);
  const [rule] = rules.sort((a, b) => specificity(b) - specificity(a));
  const allowPaid = project.allowPaidSending;

  // A provider named in the request comes before every rule.
  if (!rule || email.requestedProviderId) {
    const { routingStrategy: strategy, defaultProviderId } = project;
    return {
      strategy,
      allowPaid,
      providers: providers.map((provider) =>
        provider.id === defaultProviderId ? { ...provider, priority: -1 } : provider,
      ),
    };
  }
  const targets = new Map(rule.providers.map((target) => [target.providerId, target]));
  return {
    strategy: rule.strategy,
    allowPaid,
    providers:
      targets.size === 0
        ? providers
        : providers.flatMap((provider) => {
            const target = targets.get(provider.id);
            return target
              ? [{ ...provider, priority: target.priority, weight: target.weight }]
              : [];
          }),
  };
}

/** Why this email may no longer be sent. The project or sender may have been stopped since then. */
export async function findStop(tx: Tx, email: Email): Promise<string | null> {
  const { status } = await tx.project.findUniqueOrThrow({ where: { id: email.projectId } });
  if (status === 'paused') return 'paused';
  if (status !== 'active') return 'The project is archived';
  const sender = await tx.sender.count({
    where: {
      email: email.fromEmail,
      enabled: true,
      projects: { some: { projectId: email.projectId } },
    },
  });
  return sender > 0 ? null : 'The project may no longer send from this address';
}

/** Share of the tightest limit that is still free. Unlimited providers count as full. */
function remainingShare({ limits, used }: QuotaState): number {
  const shares = (['day', 'month'] as const).map((period) => {
    const limit = limits?.[period];
    if (limit === null || limit === undefined) return 1;
    return limit === 0 ? 0 : (limit - used[period]) / limit;
  });
  return Math.min(...shares);
}

function costOfNextEmail({ settings, used }: QuotaState): number {
  const { freeDailyLimit, freeMonthlyLimit, costPerThousand } = settings;
  const isFree =
    (freeDailyLimit !== null || freeMonthlyLimit !== null) &&
    used.day < (freeDailyLimit ?? Infinity) &&
    used.month < (freeMonthlyLimit ?? Infinity);
  return isFree ? 0 : (costPerThousand ?? 0);
}

type Rankable = Pick<RoutedProvider, 'id' | 'priority' | 'weight'>;

/** Best provider first. `turn` counts the emails of the project and drives the rotations. */
export function rank<T extends Rankable>(
  strategy: RoutingStrategy,
  providers: T[],
  quotas: Map<string, QuotaState>,
  turn: number,
): T[] {
  const byPriority = [...providers].sort(
    (a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1),
  );
  const quota = ({ id }: T) => quotas.get(id)!;
  switch (strategy) {
    case 'priority':
      return byPriority;
    case 'round_robin': {
      const start = byPriority.length > 0 ? turn % byPriority.length : 0;
      return [...byPriority.slice(start), ...byPriority.slice(0, start)];
    }
    case 'weighted_round_robin': {
      const total = byPriority.reduce((sum, { weight }) => sum + weight, 0);
      let position = total > 0 ? turn % total : 0;
      const chosen = byPriority.find(({ weight }) => (position -= weight) < 0);
      return chosen ? [chosen, ...byPriority.filter((item) => item !== chosen)] : byPriority;
    }
    case 'quota':
      return byPriority.sort((a, b) => remainingShare(quota(b)) - remainingShare(quota(a)));
    case 'cost':
      return byPriority.sort((a, b) => costOfNextEmail(quota(a)) - costOfNextEmail(quota(b)));
  }
}

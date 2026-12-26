import type { Tx } from './client.js';
import type { MessageCategory } from './generated/client.js';

export interface SuppressionScope {
  projectId?: string | null;
  domainId?: string | null;
  category?: MessageCategory | null;
}

/** Keeps scopes with null parts unique, which a unique index alone does not. */
export const suppressionScopeKey = ({ projectId, domainId, category }: SuppressionScope): string =>
  [
    projectId ? `project:${projectId}` : domainId ? `domain:${domainId}` : 'org',
    category ?? 'all',
  ].join(':');

export const domainOf = (email: string): string => email.slice(email.lastIndexOf('@') + 1);

/** Recipients that must not get an email from this sender in this category. */
export async function findSuppressed(
  tx: Tx,
  email: {
    projectId: string;
    fromEmail: string;
    category: MessageCategory;
    to: string[];
    cc: string[];
    bcc: string[];
  },
): Promise<string[]> {
  const recipients = [...email.to, ...email.cc, ...email.bcc].map((item) => item.toLowerCase());
  const entries = await tx.suppressionEntry.findMany({
    where: {
      email: { in: recipients },
      AND: [
        { OR: [{ category: null }, { category: email.category }] },
        { OR: [{ projectId: null }, { projectId: email.projectId }] },
        { OR: [{ domainId: null }, { domain: { name: domainOf(email.fromEmail) } }] },
      ],
    },
    select: { email: true },
    distinct: ['email'],
  });
  return entries.map((entry) => entry.email);
}

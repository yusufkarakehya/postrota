import type { Tx } from '@postrota/database';
import { LOCALES } from '@postrota/email-templates';
import type { PermissionKey } from '@postrota/shared';
import { z } from 'zod';

export const SYSTEM_EMAIL_KEY = 'system_email';
export const systemEmailSetting = z.object({
  projectId: z.uuid(),
  from: z.string(),
  locale: z.enum(LOCALES),
});

/** Whoever has one of these decides which server emails pass through. */
const CHANGES_SENDING: ReadonlySet<PermissionKey> = new Set([
  'projects:manage',
  'providers:manage',
  'domains:manage',
]);

/**
 * Emails of Postrota itself carry password reset links, also those of platform administrators. In
 * the organization that sends them, only platform administrators may choose where they go.
 * `tx` has to belong to that organization: it only sees its own projects.
 */
export async function isReservedForPlatform(tx: Tx, permission: PermissionKey): Promise<boolean> {
  if (!CHANGES_SENDING.has(permission)) return false;
  const row = await tx.systemSetting.findUnique({ where: { key: SYSTEM_EMAIL_KEY } });
  if (!row) return false;
  const { projectId } = systemEmailSetting.parse(row.value);
  return (await tx.project.count({ where: { id: projectId } })) > 0;
}

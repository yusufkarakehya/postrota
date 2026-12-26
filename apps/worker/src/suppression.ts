import { suppressionScopeKey, type SuppressionReason, type Tx } from '@postrota/database';

/** Organization-wide and for every category, so no other provider or project repeats the mistake. */
export async function suppress(
  tx: Tx,
  organizationId: string,
  email: string,
  reason: SuppressionReason,
  note: string,
): Promise<void> {
  await tx.suppressionEntry.createMany({
    data: [
      {
        organizationId,
        email: email.toLowerCase(),
        reason,
        scopeKey: suppressionScopeKey({}),
        note: note.slice(0, 500),
      },
    ],
    skipDuplicates: true,
  });
}

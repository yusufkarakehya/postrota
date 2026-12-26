import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@postrota/database';

export interface Actor {
  userId: string | null;
  ip: string | null;
  requestId: string | null;
}

export interface AuditEntry {
  action: string;
  organizationId?: string;
  targetType?: string;
  targetId?: string;
  data?: Prisma.InputJsonObject;
}

@Injectable()
export class AuditService {
  /** Takes the caller's transaction, so an action and its audit entry commit together. */
  async record(tx: Tx, actor: Actor, entry: AuditEntry): Promise<void> {
    // createMany has no RETURNING, which row-level security would otherwise check as a read.
    await tx.auditLog.createMany({ data: [{ ...actor, ...entry }] });
  }
}

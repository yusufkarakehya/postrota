import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Database, Tx, User } from '@postrota/database';
import { AppError, generateToken, hashToken } from '@postrota/shared';
import type { AccessTokenPayload } from '../access/access.guard.js';
import { DATABASE } from '../infra/infra.module.js';

export const ACCESS_TOKEN_SECONDS = 15 * 60;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
/** Two tabs refreshing at once look like token theft. Within this window we only reject. */
const REUSE_GRACE_MS = 10_000;

export interface Session {
  user: User;
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

@Injectable()
export class SessionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly jwt: JwtService,
  ) {}

  /** Runs in the caller's transaction, so an account is never created without its session. */
  async start(tx: Tx, user: User): Promise<Session> {
    const current = await this.lockUser(tx, user.id);
    if (current.status !== 'active' || current.tokenVersion !== user.tokenVersion) {
      throw new AppError('unauthenticated', 'Session is no longer valid');
    }
    const refreshExpiresAt = new Date(Date.now() + SESSION_MS);
    const refreshToken = await this.issue(tx, user.id, randomUUID(), refreshExpiresAt);
    return this.toSession(user, refreshToken, refreshExpiresAt);
  }

  async refresh(token: string): Promise<Session> {
    const invalid = () => new AppError('unauthenticated', 'Session has ended');
    const row = await this.db.client.refreshToken.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!row) throw invalid();

    const outcome = await this.db.client.$transaction(async (tx) => {
      const user = await this.lockUser(tx, row.userId);
      const current = await tx.refreshToken.findUnique({ where: { id: row.id } });
      const now = new Date();
      if (!current || current.revokedAt || current.expiresAt <= now || user.status !== 'active') {
        return 'invalid';
      }
      if (current.usedAt) {
        if (now.getTime() - current.usedAt.getTime() < REUSE_GRACE_MS) return 'concurrent';
        await this.revokeFamily(tx, current.familyId);
        return 'invalid';
      }
      await tx.refreshToken.update({ where: { id: current.id }, data: { usedAt: now } });
      const next = await this.issue(tx, user.id, current.familyId, current.expiresAt);
      return { user, next };
    });

    if (outcome === 'invalid') throw invalid();
    if (outcome === 'concurrent') {
      throw new AppError('refresh_conflict', 'Session was just refreshed by another request');
    }
    return this.toSession(outcome.user, outcome.next, row.expiresAt);
  }

  async end(token: string): Promise<void> {
    const row = await this.db.client.refreshToken.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!row) return;
    await this.db.client.$transaction(async (tx) => {
      await this.lockUser(tx, row.userId);
      await this.revokeFamily(tx, row.familyId);
    });
  }

  /** Ends every session and forgets trusted devices. Bumping tokenVersion also kills access tokens still in use. */
  async replacePassword(tx: Tx, user: User, passwordHash: string): Promise<User> {
    const userId = user.id;
    const current = await this.lockUser(tx, userId);
    // Another request changed the password after this one verified the old password.
    if (current.tokenVersion !== user.tokenVersion) {
      throw new AppError('unauthenticated', 'Session is no longer valid');
    }
    await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await tx.loginCode.deleteMany({ where: { userId } });
    await tx.trustedDevice.deleteMany({ where: { userId } });
    return tx.user.update({
      where: { id: userId },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    });
  }

  /** Serializes session changes per user, so a refresh cannot outlive a revocation. */
  private async lockUser(tx: Tx, userId: string): Promise<User> {
    await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    return tx.user.findUniqueOrThrow({ where: { id: userId } });
  }

  private async revokeFamily(tx: Tx, familyId: string): Promise<void> {
    await tx.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issue(tx: Tx, userId: string, familyId: string, expiresAt: Date) {
    const token = generateToken();
    await tx.refreshToken.create({
      data: { userId, familyId, tokenHash: hashToken(token), expiresAt },
    });
    return token;
  }

  private async toSession(
    user: User,
    refreshToken: string,
    refreshExpiresAt: Date,
  ): Promise<Session> {
    const payload: AccessTokenPayload = { sub: user.id, ver: user.tokenVersion };
    const accessToken = await this.jwt.signAsync(payload);
    return { user, accessToken, refreshToken, refreshExpiresAt };
  }
}

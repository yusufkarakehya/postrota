import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, Tx, User } from '@postrota/database';
import {
  AppError,
  generateToken,
  hashToken,
  RESCUE_CODE,
  rescueCodeHash,
  tokenMatchesHash,
} from '@postrota/shared';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import { RateLimiter } from '../infra/rate-limiter.js';
import { SystemMailService } from '../system/system-mail.service.js';

/** The email says "10 minutes". */
const CODE_MS = 10 * 60 * 1000;
const TRUST_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FAILURES = 5;
const WINDOW_SECONDS = 15 * 60;
const DAY_SECONDS = 24 * 60 * 60;

/** The password was right, and the code is still missing. */
export interface CodeRequired {
  verification: {
    token: string;
    /** False when no email could be queued. Then only a code made on the server helps. */
    emailSent: boolean;
  };
}

export interface Trust {
  token: string;
  expiresAt: Date;
}

@Injectable()
export class LoginCodeService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly mail: SystemMailService,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
  ) {}

  /** Without a system email nobody could receive a code, not even the first administrator. */
  async isNeeded(userId: string, deviceToken: string | null): Promise<boolean> {
    if (!(await this.mail.isConfigured())) return false;
    if (!deviceToken) return true;
    const device = await this.db.client.trustedDevice.findFirst({
      where: { userId, tokenHash: hashToken(deviceToken), expiresAt: { gt: new Date() } },
    });
    return device === null;
  }

  async send(user: User): Promise<CodeRequired> {
    await this.limiter.consume(`login-code-send:${user.id}`, 5, WINDOW_SECONDS);
    const token = generateToken();
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await this.db.client.loginCode.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(token),
        codeHash: hashToken(`${token}:${code}`),
        expiresAt: new Date(Date.now() + CODE_MS),
      },
    });
    const emailSent = await this.mail.send('login-code', user.email, { name: user.name, code });
    return { verification: { token, emailSent } };
  }

  /** Returns the user whose password was entered before. Every code works once. */
  async check(token: string, input: string, actor: Actor): Promise<User> {
    await this.limiter.consume(`login-code:${actor.ip}`, 30, WINDOW_SECONDS);
    const expired = () => new AppError('login_code_expired', 'This code is no longer valid');
    const pending = await this.db.client.loginCode.findFirst({
      where: { tokenHash: hashToken(token), expiresAt: { gt: new Date() } },
      include: { user: true },
    });
    if (!pending) throw expired();
    const { id, user, codeHash } = pending;
    const code = input.replace(/[\s-]/g, '').toLowerCase();

    if (RESCUE_CODE.test(code)) {
      const rescued = await this.db.client.loginCode.deleteMany({
        where: {
          userId: user.id,
          tokenHash: null,
          codeHash: rescueCodeHash(user.id, code),
          expiresAt: { gt: new Date() },
        },
      });
      if (rescued.count === 0) return this.refuse(user, actor);
      await this.db.client.loginCode.deleteMany({ where: { id } });
      return user;
    }

    // Someone who knows the password could otherwise go on guessing with new codes.
    const tries = `login-code-try:${user.id}`;
    await this.limiter.consume(tries, 30, DAY_SECONDS);
    // Counted before comparing, so that parallel requests get no extra guesses.
    const counted = await this.db.client.loginCode.updateMany({
      where: { id, failures: { lt: MAX_FAILURES } },
      data: { failures: { increment: 1 } },
    });
    if (counted.count === 0) throw expired();
    if (!tokenMatchesHash(`${token}:${code}`, codeHash)) return this.refuse(user, actor);
    const used = await this.db.client.loginCode.deleteMany({ where: { id } });
    if (used.count === 0) throw expired();
    await this.limiter.reset(tries);
    return user;
  }

  /** Lets this browser skip the code from now on. */
  async trust(tx: Tx, userId: string): Promise<Trust> {
    const token = generateToken();
    const expiresAt = new Date(Date.now() + TRUST_MS);
    await tx.trustedDevice.create({ data: { userId, tokenHash: hashToken(token), expiresAt } });
    return { token, expiresAt };
  }

  private async refuse(user: User, actor: Actor): Promise<never> {
    await this.db.withSystem((tx) =>
      this.audit.record(tx, { ...actor, userId: user.id }, { action: 'auth.login_code_refused' }),
    );
    throw new AppError('invalid_login_code', 'The code is not correct');
  }
}

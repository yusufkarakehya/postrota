import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  hashPassword,
  verifyPassword,
  type Database,
  type Tx,
  type User,
} from '@postrota/database';
import { AppError, generateToken, hashToken } from '@postrota/shared';
import { CONFIG, type Config } from '../config.js';
import { AuditService, type Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import { RateLimiter } from '../infra/rate-limiter.js';
import { SystemMailService } from '../system/system-mail.service.js';
import type {
  AcceptInvitationDto,
  ChangePasswordDto,
  LoginCodeDto,
  LoginDto,
  RegisterDto,
  ResetPasswordDto,
} from './auth.dto.js';
import { LoginCodeService, type CodeRequired, type Trust } from './login-code.service.js';
import { SessionService, type Session } from './session.service.js';

const WINDOW_SECONDS = 15 * 60;
/** The email says "one hour". */
const RESET_MS = 60 * 60 * 1000;
const invalidCredentials = () =>
  new AppError('invalid_credentials', 'Email or password is incorrect');

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /** Verified for unknown emails so both cases take the same time. */
  private readonly dummyHash = hashPassword('postrota-timing-equalizer');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
    private readonly sessions: SessionService,
    private readonly codes: LoginCodeService,
    private readonly mail: SystemMailService,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
  ) {}

  async login(
    { email, password }: LoginDto,
    actor: Actor,
    deviceToken: string | null,
  ): Promise<Session | CodeRequired> {
    const user = await this.checkPassword(email, password, actor);
    return this.afterPassword(user, actor, deviceToken);
  }

  /** The second step: the code from the email. */
  async verifyLogin(
    { token, code, trustDevice }: LoginCodeDto,
    actor: Actor,
  ): Promise<{ session: Session; trust: Trust | null }> {
    const user = await this.codes.check(token, code, actor);
    return this.db.withSystem(async (tx) => {
      const session = await this.startSession(tx, user, actor);
      return { session, trust: trustDevice ? await this.codes.trust(tx, user.id) : null };
    });
  }

  private async afterPassword(user: User, actor: Actor, deviceToken: string | null) {
    if (await this.codes.isNeeded(user.id, deviceToken)) return this.codes.send(user);
    return this.db.withSystem((tx) => this.startSession(tx, user, actor));
  }

  private async startSession(tx: Tx, user: User, actor: Actor): Promise<Session> {
    const session = await this.sessions.start(tx, user);
    await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.audit.record(tx, { ...actor, userId: user.id }, { action: 'auth.login' });
    return session;
  }

  async register(dto: RegisterDto, actor: Actor): Promise<Session> {
    if (!this.config.ALLOW_REGISTRATION) {
      throw new AppError('registration_disabled', 'Registration is closed');
    }
    await this.limiter.consume(`register:${actor.ip}`, 10, 60 * 60);
    const passwordHash = await hashPassword(dto.password);
    return this.db.withSystem(async (tx) => {
      const created = await tx.user.create({
        data: { email: dto.email, name: dto.name, passwordHash },
      });
      const owner = await tx.role.findUniqueOrThrow({ where: { key: 'owner' } });
      const organization = await tx.organization.create({ data: { name: dto.organizationName } });
      await tx.organizationMember.create({
        data: { organizationId: organization.id, userId: created.id, roleId: owner.id },
      });
      await this.audit.record(
        tx,
        { ...actor, userId: created.id },
        { action: 'organization.created', organizationId: organization.id },
      );
      return this.sessions.start(tx, created);
    });
  }

  async changePassword(user: User, dto: ChangePasswordDto, actor: Actor): Promise<Session> {
    await this.limiter.consume(`change-password:${user.id}`, 5, WINDOW_SECONDS);
    if (!(await verifyPassword(user.passwordHash, dto.currentPassword))) throw invalidCredentials();
    const passwordHash = await hashPassword(dto.newPassword);
    return this.db.withSystem(async (tx) => {
      const updated = await this.sessions.replacePassword(tx, user, passwordHash);
      await this.audit.record(tx, actor, { action: 'auth.password_changed' });
      return this.sessions.start(tx, updated);
    });
  }

  /** Answers the same for every address, so nobody learns who has an account. */
  async forgotPassword(email: string, actor: Actor): Promise<void> {
    await this.limiter.consume(`forgot:${actor.ip}`, 10, WINDOW_SECONDS);
    await this.limiter.consume(`forgot:${email}`, 3, WINDOW_SECONDS);
    // Not awaited: the time it takes would give the answer away.
    void this.sendReset(email, actor).catch((error: unknown) =>
      this.logger.error({ err: error }, 'Password reset failed'),
    );
  }

  private async sendReset(email: string, actor: Actor): Promise<void> {
    const user = await this.db.client.user.findUnique({ where: { email } });
    if (!user || user.status !== 'active') return;
    const token = generateToken();
    await this.db.withSystem(async (tx) => {
      await tx.passwordReset.deleteMany({ where: { userId: user.id } });
      await tx.passwordReset.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + RESET_MS),
        },
      });
      await this.audit.record(
        tx,
        { ...actor, userId: user.id },
        { action: 'auth.password_reset_requested' },
      );
    });
    // After the # so that the token never reaches a server log or another site.
    const actionUrl = `${this.config.PANEL_URL}/reset-password#${token}`;
    await this.mail.send('password-reset', email, { name: user.name, actionUrl });
  }

  async resetPassword({ token, password }: ResetPasswordDto, actor: Actor): Promise<void> {
    await this.limiter.consume(`reset:${actor.ip}`, 20, WINDOW_SECONDS);
    const invalid = () => new AppError('not_found', 'This link is invalid or has expired');
    const pending = { tokenHash: hashToken(token), usedAt: null, expiresAt: { gt: new Date() } };
    const reset = await this.db.client.passwordReset.findFirst({
      where: pending,
      include: { user: true },
    });
    if (!reset || reset.user.status !== 'active') throw invalid();
    const passwordHash = await hashPassword(password);
    await this.db.withSystem(async (tx) => {
      const { count } = await tx.passwordReset.updateMany({
        where: pending,
        data: { usedAt: new Date() },
      });
      if (count === 0) throw invalid();
      await this.sessions.replacePassword(tx, reset.user, passwordHash);
      await this.audit.record(
        tx,
        { ...actor, userId: reset.userId },
        { action: 'auth.password_reset' },
      );
    });
  }

  async acceptInvitation(
    dto: AcceptInvitationDto,
    actor: Actor,
    deviceToken: string | null,
  ): Promise<Session | CodeRequired> {
    await this.limiter.consume(`accept-invitation:${actor.ip}`, 20, WINDOW_SECONDS);
    const invalid = () => new AppError('not_found', 'Invitation is invalid or has expired');
    const pending = {
      acceptedAt: null,
      revokedAt: null,
      expiresAt: { gt: new Date() },
      organization: { status: 'active' as const },
    };

    const invitation = await this.db.withSystem((tx) =>
      tx.invitation.findFirst({ where: { tokenHash: hashToken(dto.token), ...pending } }),
    );
    if (!invitation) throw invalid();

    const { email } = invitation;
    const existing = await this.db.client.user.findUnique({ where: { email } });
    let newAccount: { email: string; name: string; passwordHash: string } | null = null;
    if (existing) {
      await this.checkPassword(email, dto.password, actor);
    } else {
      if (!dto.name || dto.password.length < 12) {
        throw new AppError(
          'validation_failed',
          'New accounts need a name and a password of at least 12 characters',
        );
      }
      newAccount = { email, name: dto.name, passwordHash: await hashPassword(dto.password) };
    }

    const session = await this.db.withTenant(invitation.organizationId, async (tx) => {
      const claimed = await tx.invitation.updateMany({
        where: { id: invitation.id, ...pending },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count === 0) throw invalid();
      const member = newAccount ? await tx.user.create({ data: newAccount }) : existing!;
      await tx.organizationMember.create({
        data: {
          organizationId: invitation.organizationId,
          userId: member.id,
          roleId: invitation.roleId,
        },
      });
      await this.audit.record(
        tx,
        { ...actor, userId: member.id },
        { action: 'member.joined', organizationId: invitation.organizationId },
      );
      return existing ? null : this.sessions.start(tx, member);
    });
    // An existing account needs its code here too, or invitations would be a way around it.
    return session ?? this.afterPassword(existing!, actor, deviceToken);
  }

  private async checkPassword(email: string, password: string, actor: Actor): Promise<User> {
    const pair = `login:${actor.ip}:${email}`;
    await this.limiter.consume(`login:${actor.ip}`, 30, WINDOW_SECONDS);
    await this.limiter.consume(pair, 5, WINDOW_SECONDS);
    // Higher than the per-IP limit, so one attacker cannot easily lock out the real user.
    await this.limiter.consume(`login:${email}`, 50, WINDOW_SECONDS);

    const user = await this.db.client.user.findUnique({ where: { email } });
    const matches = await verifyPassword(user?.passwordHash ?? (await this.dummyHash), password);
    if (!user || !matches || user.status !== 'active') throw invalidCredentials();
    await this.limiter.reset(pair);
    return user;
  }
}

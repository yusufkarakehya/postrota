import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Database, User } from '@postrota/database';
import { AppError } from '@postrota/shared';
import type { CookieOptions, Request, Response } from 'express';
import { CurrentActor, CurrentUser, Public, type UserAuth } from '../access/access.js';
import { CONFIG, type Config } from '../config.js';
import type { Actor } from '../infra/audit.service.js';
import { DATABASE } from '../infra/infra.module.js';
import { SystemMailService } from '../system/system-mail.service.js';
import {
  AcceptInvitationDto,
  ChangePasswordDto,
  ForgotPasswordDto,
  LoginCodeDto,
  LoginDto,
  RegisterDto,
  ResetPasswordDto,
} from './auth.dto.js';
import { AuthService } from './auth.service.js';
import type { CodeRequired } from './login-code.service.js';
import { ACCESS_TOKEN_SECONDS, SessionService, type Session } from './session.service.js';

const REFRESH_COOKIE = 'postrota_refresh';
const DEVICE_COOKIE = 'postrota_device';

const presentUser = ({ id, email, name, isSuperAdmin }: User) => ({
  id,
  email,
  name,
  isSuperAdmin,
});

@ApiTags('Auth')
@Controller('manage/v1/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly mail: SystemMailService,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** What the sign-in page can offer. */
  @Public()
  @Get('options')
  async options() {
    return {
      registration: this.config.ALLOW_REGISTRATION,
      passwordReset: await this.mail.isConfigured(),
      apiUrl: this.config.API_PUBLIC_URL,
    };
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(204)
  forgotPassword(@Body() { email }: ForgotPasswordDto, @CurrentActor() actor: Actor) {
    return this.auth.forgotPassword(email, actor);
  }

  @Public()
  @Post('reset-password')
  @HttpCode(204)
  resetPassword(@Body() dto: ResetPasswordDto, @CurrentActor() actor: Actor) {
    return this.auth.resetPassword(dto, actor);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @CurrentActor() actor: Actor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const device = this.readCookie(request, DEVICE_COOKIE);
    return this.answer(response, await this.auth.login(dto, actor, device));
  }

  @Public()
  @Post('login/verify')
  @HttpCode(200)
  async verifyLogin(
    @Body() dto: LoginCodeDto,
    @CurrentActor() actor: Actor,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { session, trust } = await this.auth.verifyLogin(dto, actor);
    if (trust) {
      response.cookie(DEVICE_COOKIE, trust.token, {
        ...this.cookieOptions(),
        expires: trust.expiresAt,
      });
    }
    return this.respond(response, session);
  }

  @Public()
  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @CurrentActor() actor: Actor,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.respond(response, await this.auth.register(dto, actor));
  }

  @Public()
  @Post('accept-invitation')
  @HttpCode(200)
  async acceptInvitation(
    @Body() dto: AcceptInvitationDto,
    @CurrentActor() actor: Actor,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const device = this.readCookie(request, DEVICE_COOKIE);
    return this.answer(response, await this.auth.acceptInvitation(dto, actor, device));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const token = this.readCookie(request, REFRESH_COOKIE);
    if (!token) throw new AppError('unauthenticated', 'Session has ended');
    return this.respond(response, await this.sessions.refresh(token));
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const token = this.readCookie(request, REFRESH_COOKIE);
    if (token) await this.sessions.end(token);
    response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @ApiBearerAuth('user')
  @Get('me')
  async me(@CurrentUser() { user }: UserAuth) {
    const memberships = await this.db.withSystem((tx) =>
      tx.organizationMember.findMany({
        where: { userId: user.id },
        select: {
          organization: { select: { id: true, name: true, status: true } },
          role: { select: { key: true, permissions: { select: { permissionKey: true } } } },
        },
        orderBy: { id: 'asc' },
      }),
    );
    return {
      user: presentUser(user),
      organizations: memberships.map(({ organization, role }) => ({
        ...organization,
        role: role.key,
        permissions: role.permissions.map(({ permissionKey }) => permissionKey),
      })),
    };
  }

  @ApiBearerAuth('user')
  @Post('change-password')
  @HttpCode(200)
  async changePassword(
    @CurrentUser() { user }: UserAuth,
    @Body() dto: ChangePasswordDto,
    @CurrentActor() actor: Actor,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.respond(response, await this.auth.changePassword(user, dto, actor));
  }

  private answer(response: Response, result: Session | CodeRequired) {
    if (!('verification' in result)) return this.respond(response, result);
    response.setHeader('Cache-Control', 'no-store');
    return result;
  }

  private respond(response: Response, session: Session) {
    response.cookie(REFRESH_COOKIE, session.refreshToken, {
      ...this.cookieOptions(),
      expires: session.refreshExpiresAt,
    });
    response.setHeader('Cache-Control', 'no-store');
    return {
      accessToken: session.accessToken,
      expiresIn: ACCESS_TOKEN_SECONDS,
      user: presentUser(session.user),
    };
  }

  private readCookie(request: Request, name: string): string | null {
    const value = (request.cookies as Record<string, unknown>)[name];
    return typeof value === 'string' && value.length <= 200 ? value : null;
  }

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.config.NODE_ENV === 'production',
      path: '/manage/v1/auth',
    };
  }
}

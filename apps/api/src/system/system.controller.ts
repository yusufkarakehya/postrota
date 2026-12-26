import { Body, Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AppError } from '@postrota/shared';
import { CurrentActor, CurrentUser, type UserAuth } from '../access/access.js';
import type { Actor } from '../infra/audit.service.js';
import { SystemEmailDto } from './system.dto.js';
import { SystemMailService } from './system-mail.service.js';

function assertAdmin({ user }: UserAuth) {
  if (!user.isSuperAdmin) throw new AppError('forbidden', 'Only for platform administrators');
}

@ApiTags('System')
@ApiBearerAuth('user')
@Controller('manage/v1/system/email')
export class SystemController {
  constructor(private readonly mail: SystemMailService) {}

  @Get()
  async get(@CurrentUser() auth: UserAuth) {
    assertAdmin(auth);
    return { email: await this.mail.read() };
  }

  @Put()
  async set(
    @CurrentUser() auth: UserAuth,
    @Body() dto: SystemEmailDto,
    @CurrentActor() actor: Actor,
  ) {
    assertAdmin(auth);
    return { email: await this.mail.write(dto, actor) };
  }

  @Delete()
  @HttpCode(204)
  async clear(@CurrentUser() auth: UserAuth, @CurrentActor() actor: Actor) {
    assertAdmin(auth);
    await this.mail.clear(actor);
  }

  /** Sends one email to the administrator who asks for it. */
  @Post('test')
  @HttpCode(202)
  test(@CurrentUser() auth: UserAuth) {
    assertAdmin(auth);
    return this.mail.sendTest(auth.user.email);
  }
}

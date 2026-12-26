import { ApiProperty } from '@nestjs/swagger';
import { LOCALES, type Locale } from '@postrota/email-templates';
import { IsEmail, IsIn, IsUUID } from 'class-validator';
import { NormalizeEmail } from '../common/validation.js';

export class SystemEmailDto {
  @ApiProperty({ description: 'The project that sends invitations and password emails' })
  @IsUUID()
  projectId!: string;

  @ApiProperty()
  @NormalizeEmail()
  @IsEmail()
  from!: string;

  @ApiProperty({ enum: LOCALES })
  @IsIn(LOCALES)
  locale!: Locale;
}

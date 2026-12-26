import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsString, Length, MaxLength } from 'class-validator';
import { NormalizeEmail, Optional, Trim } from '../common/validation.js';

export class LoginDto {
  @ApiProperty()
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty()
  @IsString()
  @Length(1, 200)
  password!: string;
}

export class LoginCodeDto {
  @ApiProperty({ description: 'From the answer to the login' })
  @IsString()
  @Length(1, 200)
  token!: string;

  @ApiProperty({ description: 'Six digits from the email, or a code made on the server' })
  @IsString()
  @Length(6, 40)
  code!: string;

  @ApiPropertyOptional({ description: 'Asks this browser for no code during the next 30 days' })
  @Optional()
  @IsBoolean()
  trustDevice?: boolean;
}

export class RegisterDto {
  @ApiProperty()
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ minLength: 12 })
  @IsString()
  @Length(12, 200)
  password!: string;

  @ApiProperty()
  @Trim()
  @IsString()
  @Length(1, 100)
  name!: string;

  @ApiProperty()
  @Trim()
  @IsString()
  @Length(1, 100)
  organizationName!: string;
}

export class ChangePasswordDto {
  @ApiProperty()
  @IsString()
  @Length(1, 200)
  currentPassword!: string;

  @ApiProperty({ minLength: 12 })
  @IsString()
  @Length(12, 200)
  newPassword!: string;
}

export class ForgotPasswordDto {
  @ApiProperty()
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty()
  @IsString()
  @Length(1, 200)
  token!: string;

  @ApiProperty({ minLength: 12 })
  @IsString()
  @Length(12, 200)
  password!: string;
}

export class AcceptInvitationDto {
  @ApiProperty()
  @IsString()
  @Length(1, 200)
  token!: string;

  @ApiProperty({ description: 'Existing account password, or a new one of 12+ characters' })
  @IsString()
  @Length(1, 200)
  password!: string;

  @ApiPropertyOptional({ description: 'Required when the email has no account yet' })
  @Optional()
  @Trim()
  @IsString()
  @Length(1, 100)
  name?: string;
}

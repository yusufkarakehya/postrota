import { ApiProperty } from '@nestjs/swagger';
import { ROLE_KEYS, type RoleKey } from '@postrota/shared';
import { IsEmail, IsIn, IsString, Length, MaxLength } from 'class-validator';
import { NormalizeEmail, Trim } from '../common/validation.js';

export class OrganizationDto {
  @ApiProperty()
  @Trim()
  @IsString()
  @Length(1, 100)
  name!: string;
}

export class UpdateMemberDto {
  @ApiProperty({ enum: ROLE_KEYS })
  @IsIn(ROLE_KEYS)
  role!: RoleKey;
}

export class CreateInvitationDto extends UpdateMemberDto {
  @ApiProperty()
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

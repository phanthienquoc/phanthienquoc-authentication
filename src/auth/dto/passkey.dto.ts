import { IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

export class PasskeyPayloadDto {
  @IsString()
  @MaxLength(20_000)
  id!: string;

  @IsString()
  @MaxLength(20_000)
  rawId!: string;

  @IsOptional()
  @IsString()
  type?: string;

  @IsObject()
  response!: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  clientExtensionResults?: Record<string, unknown>;

  // WebAuthn defines this as a string; clients ignore values they do not know.
  @IsOptional()
  @IsString()
  @MaxLength(64)
  authenticatorAttachment?: string;
}

export class RenamePasskeyDto {
  @IsString()
  @MaxLength(80)
  friendlyName!: string;
}

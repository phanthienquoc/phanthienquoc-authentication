import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class OAuthAuthorizeDto {
  @IsString()
  @Matches(/^code$/)
  responseType!: string;

  @IsString()
  @Matches(/^[a-z0-9][a-z0-9._-]{2,63}$/)
  clientId!: string;

  @IsString()
  @MaxLength(2048)
  redirectUri!: string;

  @IsString()
  @Matches(/^[A-Za-z0-9_-]{32,256}$/)
  state!: string;

  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  codeChallenge!: string;

  @IsString()
  @Matches(/^S256$/)
  codeChallengeMethod!: string;
}

export class OAuthAuthorizeCompleteDto {
  @IsString()
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  transactionId!: string;
}

export class OAuthTokenDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  code!: string;

  @IsString()
  @Matches(/^[a-z0-9][a-z0-9._-]{2,63}$/)
  clientId!: string;

  @IsString()
  @MaxLength(2048)
  redirectUri!: string;

  @IsString()
  @MinLength(43)
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9._~-]+$/)
  codeVerifier!: string;
}

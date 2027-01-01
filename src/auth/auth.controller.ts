import {
  Body, Controller, Delete, Get, Header, Headers, HttpCode, HttpStatus, Param, Patch, Post,
  Res, UnauthorizedException,
} from '@nestjs/common';
import { isIP } from 'node:net';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { SignupDto } from './dto/signup.dto';
import { LoginDto } from './dto/login.dto';
import { MfaLoginDto, RecoveryLoginDto } from './dto/mfa-login.dto';
import { EnableMfaDto, DisableMfaDto } from './dto/mfa.dto';
import { PasskeyPayloadDto, RenamePasskeyDto } from './dto/passkey.dto';
import { OAuthAuthorizeDto, OAuthAuthorizeCompleteDto, OAuthTokenDto } from './dto/oauth.dto';
import { AuthService } from './auth.service';
import { AuthRepository } from './auth.repository';
import { JwtService } from './jwt.service';
import { MfaCryptoService } from './mfa-crypto.service';
import { MfaService } from './mfa.service';
import { PasskeyService } from './passkey.service';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly jwt: JwtService,
    private readonly repository: AuthRepository,
    private readonly mfa: MfaService,
    private readonly mfaCrypto: MfaCryptoService,
    private readonly passkey: PasskeyService,
  ) {}

  @Get('status')
  async status() {
    const passkeyConfigured = Boolean(process.env.PASSKEY_RP_ID && process.env.PASSKEY_ORIGIN);
    if (
      !process.env.SUPABASE_URL ||
      !process.env.SUPABASE_SERVICE_ROLE_KEY ||
      !process.env.JWT_SECRET ||
      !process.env.MFA_ENCRYPTION_KEY
    ) {
      return { configured: false, database: 'not_configured', passkeyConfigured };
    }
    try {
      await this.repository.ready();
      return { configured: true, database: 'connected', passkeyConfigured };
    } catch {
      return { configured: true, database: 'unavailable', passkeyConfigured };
    }
  }

  @Post('signup')
  @HttpCode(HttpStatus.CREATED)
  signup(@Body() input: SignupDto) {
    return this.auth.signup(input);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(
    @Body() input: LoginDto,
    @Headers('user-agent') userAgent: string | undefined,
    @Headers('x-forwarded-for') forwardedFor: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.auth.login(input, { userAgent, ip: this.clientIp(forwardedFor), response });
  }

  @Post('oauth/authorize')
  @HttpCode(HttpStatus.CREATED)
  async oauthAuthorize(@Body() body: OAuthAuthorizeDto) {
    const client = this.oauthClient(body.clientId, body.redirectUri);
    if (!client || body.responseType !== 'code' || body.codeChallengeMethod !== 'S256') {
      throw new UnauthorizedException('OAuth client or redirect URI is not registered');
    }
    const transactionId = randomUUID();
    const created = await this.repository.createOAuthTransaction({
      id: transactionId,
      clientId: client.clientId,
      redirectUri: client.redirectUri,
      state: body.state,
      codeChallenge: body.codeChallenge,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });
    if (!created) throw new UnauthorizedException('Unable to create authorization request');
    return { transactionId, expiresInSeconds: 300 };
  }

  @Post('oauth/authorize/complete')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store, max-age=0')
  @Header('Pragma', 'no-cache')
  async oauthAuthorizeComplete(
    @Body() body: OAuthAuthorizeCompleteDto,
    @Headers('authorization') authorization?: string,
  ) {
    const claims = this.jwt.verify(authorization?.startsWith('Bearer ') ? authorization.slice(7) : '');
    // Every browser session here is issued for the primary client, whichever client it then authorizes.
    if (!claims.aud.includes(this.oauthClients()[0].clientId)) {
      throw new UnauthorizedException('Access token is not valid for this OAuth client');
    }
    const user = await this.repository.findById(claims.sub);
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid credentials');
    if (user.mfaEnabled && typeof claims.mfa_verified_at !== 'number') {
      throw new UnauthorizedException('MFA verification is required before authorizing this client');
    }
    const code = randomBytes(32).toString('base64url');
    const grant = await this.repository.issueOAuthCode({
      transactionId: body.transactionId,
      userId: user.id,
      mfaVerifiedAt: claims.mfa_verified_at ?? null,
      codeHash: this.hash(code),
      expiresAt: new Date(Date.now() + 60 * 1000),
    });
    if (!grant) throw new UnauthorizedException('Authorization request expired or already completed');
    if (!this.oauthClient(grant.clientId, grant.redirectUri)) {
      throw new UnauthorizedException('OAuth client configuration changed');
    }
    return { code, state: grant.state, redirectUri: grant.redirectUri };
  }

  @Post('oauth/token')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store, max-age=0')
  @Header('Pragma', 'no-cache')
  async oauthToken(@Body() body: OAuthTokenDto) {
    const client = this.oauthClient(body.clientId, body.redirectUri);
    if (!client) {
      throw new UnauthorizedException('OAuth client or redirect URI is not registered');
    }
    const codeChallenge = createHash('sha256').update(body.codeVerifier).digest('base64url');
    const grant = await this.repository.consumeOAuthCode({
      codeHash: this.hash(body.code),
      clientId: client.clientId,
      redirectUri: client.redirectUri,
      codeChallenge,
    });
    if (!grant) throw new UnauthorizedException('Invalid, expired, or already used authorization code');
    const user = await this.repository.findById(grant.userId);
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid credentials');
    if (user.mfaEnabled && grant.mfaVerifiedAt === null) {
      throw new UnauthorizedException('MFA verification is required for this session');
    }
    // An access token is valid for TCE, so a client that only needs the identity never receives one.
    if (client.identityOnly) return { user: { id: user.id, email: user.email, role: user.role } };
    return {
      accessToken: this.jwt.issue(user.id, user.role, grant.mfaVerifiedAt ?? undefined),
      tokenType: 'Bearer',
      expiresIn: Number(process.env.JWT_ACCESS_TTL_SECONDS ?? 900),
    };
  }

  @Get('me')
  me(@Headers('authorization') authorization?: string) {
    const userId = this.authenticatedUserId(authorization);
    return this.auth.me(userId);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(
    @Headers('cookie') cookie: string | undefined,
    @Headers('x-forwarded-for') forwardedFor: string | undefined,
    @Headers('user-agent') userAgent: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = cookie?.match(/(?:^|;\s*)tce_refresh_token=([^;]+)/)?.[1];
    if (!token) throw new UnauthorizedException('Refresh token required');
    return this.auth.refresh(decodeURIComponent(token), {
      response, ip: this.clientIp(forwardedFor), userAgent,
    });
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  logout(
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = cookie?.match(/(?:^|;\s*)tce_refresh_token=([^;]+)/)?.[1];
    return this.auth.logout(token ? decodeURIComponent(token) : undefined, response);
  }

  @Post('mfa/setup')
  async mfaSetup(@Headers('authorization') authorization?: string) {
    const userId = this.authenticatedUserId(authorization);
    const user = await this.repository.findById(userId);
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid credentials');
    const secret = this.mfa.generateSecret();
    await this.repository.updateMfa(userId, false, this.mfaCrypto.encrypt(secret));
    return { secret };
  }

  @Post('mfa/enable')
  async mfaEnable(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: EnableMfaDto,
  ) {
    const userId = this.authenticatedUserId(authorization);
    const user = await this.repository.findById(userId);
    if (!user || user.status !== 'ACTIVE' || !user.mfaSecretEncrypted ||
        this.mfaCrypto.decrypt(user.mfaSecretEncrypted) !== body.secret) {
      throw new UnauthorizedException('Invalid MFA setup');
    }
    if (!this.mfa.verifyTotp(body.secret, body.code)) {
      throw new UnauthorizedException('Invalid MFA code');
    }
    await this.repository.updateMfa(userId, true, this.mfaCrypto.encrypt(body.secret));
    const codes = Array.from({ length: 10 }, () => this.mfa.generateRecoveryCode());
    await this.repository.createRecoveryCodes(userId, codes.map((code) => this.hash(code)));
    return { enabled: true, recoveryCodes: codes };
  }

  @Post('mfa/disable')
  async mfaDisable(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: DisableMfaDto,
  ) {
    const userId = this.authenticatedUserId(authorization);
    const user = await this.repository.findById(userId);
    if (!user || user.status !== 'ACTIVE' || !user.mfaEnabled || !user.mfaSecretEncrypted) {
      throw new UnauthorizedException('MFA is not enabled');
    }
    if (!this.mfa.verifyTotp(this.mfaCrypto.decrypt(user.mfaSecretEncrypted), body.code)) {
      throw new UnauthorizedException('Invalid MFA code');
    }
    await this.repository.updateMfa(userId, false, null);
    return { enabled: false };
  }

  @Post('mfa/login')
  async mfaLogin(
    @Body() body: MfaLoginDto,
    @Headers('user-agent') userAgent: string | undefined,
    @Headers('x-forwarded-for') forwardedFor: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const tokenHash = this.auth.hashMfaChallengeToken(body.challengeToken);
    const challengeUserId = await this.repository.findMfaLoginChallengeUserId(tokenHash);
    if (!challengeUserId) throw new UnauthorizedException('Invalid or expired MFA challenge');

    const user = await this.repository.findById(challengeUserId);
    if (!user || user.status !== 'ACTIVE' || !user.mfaEnabled || !user.mfaSecretEncrypted) {
      throw new UnauthorizedException('Invalid or expired MFA challenge');
    }

    if (!this.mfa.verifyTotp(this.mfaCrypto.decrypt(user.mfaSecretEncrypted), body.code)) {
      await this.repository.recordMfaLoginFailure(tokenHash);
      throw new UnauthorizedException('Invalid MFA code');
    }

    // Claim the challenge only after TOTP validation; the consume RPC is atomic
    // and ensures concurrent/replayed requests cannot both issue sessions.
    const consumedUserId = await this.repository.consumeMfaLoginChallenge(tokenHash);
    if (consumedUserId !== user.id) {
      throw new UnauthorizedException('Invalid or expired MFA challenge');
    }
    return this.auth.completeMfaLogin(user, {
      response, userAgent, ip: this.clientIp(forwardedFor),
    });
  }

  @Post('mfa/recovery')
  async mfaRecovery(
    @Body() body: RecoveryLoginDto,
    @Headers('user-agent') userAgent: string | undefined,
    @Headers('x-forwarded-for') forwardedFor: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    // Challenge consumption and one-time recovery-code consumption share a
    // single database transaction, preventing a code/challenge replay race.
    const userId = await this.repository.consumeMfaLoginRecovery(
      this.auth.hashMfaChallengeToken(body.challengeToken),
      this.hash(body.code),
    );
    if (!userId) throw new UnauthorizedException('Invalid or expired MFA challenge or recovery code');

    const user = await this.repository.findById(userId);
    if (!user || user.status !== 'ACTIVE' || !user.mfaEnabled) {
      throw new UnauthorizedException('MFA is not enabled for this account');
    }
    return this.auth.completeMfaRecoveryLogin(user, {
      response, userAgent, ip: this.clientIp(forwardedFor),
    });
  }

  @Get('mfa/status')
  async mfaStatus(@Headers('authorization') authorization?: string) {
    const user = await this.repository.findById(this.authenticatedUserId(authorization));
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid credentials');
    return { enabled: user.mfaEnabled };
  }

  @Post('passkey/register/options')
  async passkeyRegisterOptions(@Headers('authorization') authorization?: string) {
    return this.passkey.registrationOptions(this.authenticatedUserId(authorization));
  }

  @Post('passkey/register/verify')
  async passkeyRegisterVerify(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: PasskeyPayloadDto,
  ) {
    return this.passkey.registrationVerify(this.authenticatedUserId(authorization), body);
  }

  @Post('passkey/login/options')
  async passkeyLoginOptions() {
    return this.passkey.authenticationOptions();
  }

  @Post('passkey/login/verify')
  async passkeyLoginVerify(
    @Body() body: PasskeyPayloadDto,
    @Headers('user-agent') userAgent: string | undefined,
    @Headers('x-forwarded-for') forwardedFor: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.passkey.authenticationVerify(body, this.clientIp(forwardedFor), userAgent, response);
    return result;
  }

  @Get('passkeys')
  async passkeyList(@Headers('authorization') authorization?: string) {
    return this.passkey.list(this.authenticatedUserId(authorization));
  }

  @Patch('passkeys/:id')
  async passkeyRename(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: RenamePasskeyDto,
  ) {
    return this.passkey.rename(this.authenticatedUserId(authorization), id, body.friendlyName);
  }

  @Delete('passkeys/:id')
  async passkeyDelete(
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    return this.passkey.remove(this.authenticatedUserId(authorization), id);
  }

  /** Registered clients with their exact redirect URI. The first one is the primary client, TCE. */
  private oauthClients() {
    return [
      {
        clientId: process.env.AUTH_OAUTH_CLIENT_ID ?? 'tce-dashboard',
        redirectUri: process.env.AUTH_OAUTH_TCE_REDIRECT_URI ?? 'https://tce.mrcute.space/auth/callback',
        identityOnly: false,
      },
      {
        clientId: 'doc-truyen',
        redirectUri: process.env.AUTH_OAUTH_DOC_TRUYEN_REDIRECT_URI ?? 'https://doctruyen.mrcute.space/auth/callback',
        identityOnly: true,
      },
    ];
  }

  private oauthClient(clientId: string, redirectUri: string) {
    return this.oauthClients().find((c) => c.clientId === clientId && c.redirectUri === redirectUri);
  }

  private authenticatedUserId(authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Bearer token required');
    }
    return this.jwt.verify(authorization.slice(7)).sub;
  }

  private clientIp(value?: string) {
    const candidate = value?.split(',')[0]?.trim();
    return candidate && isIP(candidate) ? candidate : undefined;
  }

  private hash(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }

  private setRefreshCookie(response: Response, token: string) {
    response.cookie('tce_refresh_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV !== 'development',
      sameSite: 'lax',
      path: '/api/auth',
      maxAge: Number(process.env.JWT_REFRESH_TTL_SECONDS ?? 2592000) * 1000,
    });
  }
}

import { Injectable, UnauthorizedException, BadRequestException } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { isoUint8Array } from '@simplewebauthn/server/helpers';
import { AuthRepository } from './auth.repository';
import { AuthService } from './auth.service';
import { PasskeyRepository } from './passkey.repository';
import type { Response } from 'express';

const isProduction = () => process.env.NODE_ENV === 'production';
const rpName = () => process.env.PASSKEY_RP_NAME || 'MrCute';
const rpID = () => process.env.PASSKEY_RP_ID || (isProduction() ? '' : 'localhost');
// Comma-separated: passkeys share one RP ID but are used from several sites (Auth and TCE).
const origins = () => (process.env.PASSKEY_ORIGIN || (isProduction() ? '' : 'http://localhost:3000'))
  .split(',').map((value) => value.trim()).filter(Boolean);

@Injectable()
export class PasskeyService {
  constructor(
    private readonly passkeys: PasskeyRepository,
    private readonly users: AuthRepository,
    private readonly auth: AuthService,
  ) {}

  private requireConfig() {
    const configuredRpID = rpID();
    const configuredOrigins = origins();
    if (!configuredRpID || configuredOrigins.length === 0) throw new BadRequestException('Passkey is not configured');
    if (isProduction() && (configuredRpID === 'localhost' || configuredOrigins.some((value) => value.startsWith('http://localhost')))) {
      throw new BadRequestException('Passkey production domain is misconfigured');
    }
  }

  async registrationOptions(userId: string) {
    this.requireConfig();
    const user = await this.users.findById(userId);
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid credentials');
    const existing = await this.passkeys.listForUser(userId);
    const options = await generateRegistrationOptions({
      rpName: rpName(),
      rpID: rpID(),
      userID: isoUint8Array.fromUTF8String(user.id),
      userName: user.email,
      userDisplayName: user.email,
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.credential_id, transports: c.transports as any })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    await this.passkeys.createChallenge(userId, options.challenge, 'registration');
    return options;
  }

  async registrationVerify(userId: string, response: any) {
    this.requireConfig();
    const user = await this.users.findById(userId);
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid credentials');
    const clientData = JSON.parse(Buffer.from(response.response.clientDataJSON, 'base64url').toString('utf8')) as { challenge: string };
    const challenge = await this.passkeys.consumeChallenge(clientData.challenge, 'registration');
    if (!challenge || challenge.user_id !== userId) throw new UnauthorizedException('Invalid or expired passkey challenge');
    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: clientData.challenge,
      expectedOrigin: origins(),
      expectedRPID: rpID(),
      requireUserVerification: true,
    });
    if (!verification.verified || !verification.registrationInfo) throw new UnauthorizedException('Passkey registration failed');
    const credential = verification.registrationInfo.credential;
    return this.passkeys.createCredential({
      user_id: userId,
      credential_id: credential.id,
      public_key: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: (credential.transports ?? response.response.transports ?? []) as string[],
      friendly_name: 'Passkey',
    });
  }

  async authenticationOptions() {
    this.requireConfig();
    const options = await generateAuthenticationOptions({ rpID: rpID(), userVerification: 'required', allowCredentials: [] });
    await this.passkeys.createChallenge(null, options.challenge, 'authentication');
    return options;
  }

  async authenticationVerify(response: any, ip?: string, userAgent?: string, httpResponse?: Response) {
    this.requireConfig();
    const credentialId = response.id || response.rawId;
    const credential = await this.passkeys.findByCredentialId(credentialId);
    if (!credential) throw new UnauthorizedException('Passkey not registered');
    const clientData = JSON.parse(Buffer.from(response.response.clientDataJSON, 'base64url').toString('utf8')) as { challenge: string };
    const challenge = await this.passkeys.consumeChallenge(clientData.challenge, 'authentication');
    if (!challenge) throw new UnauthorizedException('Invalid or expired passkey challenge');
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: clientData.challenge,
      expectedOrigin: origins(),
      expectedRPID: rpID(),
      credential: {
        id: credential.credential_id,
        publicKey: Buffer.from(credential.public_key, 'base64url'),
        counter: credential.counter,
        transports: credential.transports as any,
      },
      requireUserVerification: true,
    });
    if (!verification.verified) throw new UnauthorizedException('Passkey authentication failed');
    const user = await this.users.findById(credential.user_id);
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid credentials');
    await this.passkeys.updateCredential(
      credential.id,
      credential.counter,
      verification.authenticationInfo.newCounter,
      response.response.transports,
    );
    if (user.mfaEnabled) return this.auth.beginMfaLogin(user);
    return this.auth.issueLoginForUser(user, { ip, userAgent, response: httpResponse });
  }

  async list(userId: string) {
    await this.requireActiveUser(userId);
    return this.passkeys.listForUser(userId);
  }

  async rename(userId: string, id: string, name: string) {
    await this.requireActiveUser(userId);
    return this.passkeys.rename(userId, id, name);
  }

  async remove(userId: string, id: string) {
    await this.requireActiveUser(userId);
    return this.passkeys.remove(userId, id);
  }

  private async requireActiveUser(userId: string) {
    const user = await this.users.findById(userId);
    if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException('Invalid credentials');
    return user;
  }
}

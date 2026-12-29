import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { PasskeyPayloadDto } from '../src/auth/dto/passkey.dto';

jest.mock('@simplewebauthn/server', () => ({
  generateAuthenticationOptions: jest.fn(),
  generateRegistrationOptions: jest.fn(),
  verifyAuthenticationResponse: jest.fn(),
  verifyRegistrationResponse: jest.fn(),
}));

import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { PasskeyService } from '../src/auth/passkey.service';

const payload = {
  id: 'credential',
  rawId: 'credential',
  type: 'public-key',
  response: {
    clientDataJSON: Buffer.from(JSON.stringify({ challenge: 'c' })).toString('base64url'),
    attestationObject: 'x',
  },
  clientExtensionResults: { credProps: { rk: true } },
  authenticatorAttachment: 'platform',
};

describe('Passkey registration', () => {
  const originalEnv = process.env;
  afterEach(() => { process.env = originalEnv; });

  it('accepts the payload browsers send', async () => {
    // Same options as src/main.ts.
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    const result = await pipe.transform(payload, { type: 'body', metatype: PasskeyPayloadDto });
    expect(result.authenticatorAttachment).toBe('platform');
  });

  it('accepts every configured origin, and only those', async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      PASSKEY_RP_ID: 'example.com',
      PASSKEY_ORIGIN: 'https://auth.example.com, https://app.example.com',
    };
    (verifyRegistrationResponse as jest.Mock).mockResolvedValue({
      verified: true,
      registrationInfo: { credential: { id: 'credential', publicKey: new Uint8Array([1]), counter: 0 } },
    });
    const service = new PasskeyService(
      {
        consumeChallenge: jest.fn().mockResolvedValue({ user_id: 'user' }),
        createCredential: jest.fn().mockImplementation(async (value) => value),
      } as any,
      { findById: jest.fn().mockResolvedValue({ status: 'ACTIVE' }) } as any,
      {} as any,
    );
    await service.registrationVerify('user', payload);
    expect(verifyRegistrationResponse).toHaveBeenCalledWith(
      expect.objectContaining({ expectedOrigin: ['https://auth.example.com', 'https://app.example.com'] }),
    );
  });
});

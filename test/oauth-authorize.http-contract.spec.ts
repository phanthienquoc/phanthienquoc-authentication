import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AuthController } from '../src/auth/auth.controller';

describe('OAuth authorize HTTP contract', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      AUTH_OAUTH_CLIENT_ID: 'tce-dashboard',
      AUTH_OAUTH_TCE_REDIRECT_URI: 'https://tce.mrcute.space/auth/callback',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('registers POST /auth/oauth/authorize (not a GET or a prefixed /api route)', () => {
    expect(Reflect.getMetadata('path', AuthController)).toBe('auth');
    expect(Reflect.getMetadata('path', AuthController.prototype.oauthAuthorize)).toBe('oauth/authorize');
    expect(Reflect.getMetadata('method', AuthController.prototype.oauthAuthorize)).toBe(RequestMethod.POST);
  });

  it('completes the Authorization Code flow with PKCE S256 and one-time code consumption', async () => {
    const redirectUri = 'https://tce.mrcute.space/auth/callback';
    const state = 's'.repeat(32);
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const codeVerifier = 'v'.repeat(43);
    const user = {
      id: 'user-1',
      role: 'USER',
      status: 'ACTIVE',
      mfaEnabled: false,
    };
    const repository = {
      createOAuthTransaction: jest.fn().mockResolvedValue(true),
      issueOAuthCode: jest.fn().mockResolvedValue({
        clientId: 'tce-dashboard',
        redirectUri,
        state,
      }),
      consumeOAuthCode: jest.fn().mockResolvedValue({
        userId: user.id,
        mfaVerifiedAt: null,
      }),
      findById: jest.fn().mockResolvedValue(user),
    };
    const jwt = {
      verify: jest.fn().mockReturnValue({ aud: ['tce-dashboard'], sub: user.id }),
      issue: jest.fn().mockReturnValue('test-access-token'),
    };
    const controller = Object.create(AuthController.prototype) as any;
    controller.repository = repository;
    controller.jwt = jwt;

    const authorization = await controller.oauthAuthorize({
      responseType: 'code',
      clientId: 'tce-dashboard',
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod: 'S256',
    });

    expect(authorization).toEqual({
      transactionId: expect.any(String),
      expiresInSeconds: 300,
    });
    expect(repository.createOAuthTransaction).toHaveBeenCalledWith(expect.objectContaining({
      id: authorization.transactionId,
      clientId: 'tce-dashboard',
      redirectUri,
      state,
      codeChallenge,
      expiresAt: expect.any(Date),
    }));

    const completed = await controller.oauthAuthorizeComplete(
      { transactionId: authorization.transactionId },
      'Bearer authenticated-session-token',
    );
    expect(completed).toEqual({
      code: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      state,
      redirectUri,
    });
    expect(repository.issueOAuthCode).toHaveBeenCalledWith(expect.objectContaining({
      transactionId: authorization.transactionId,
      userId: user.id,
      codeHash: createHash('sha256').update(completed.code).digest('hex'),
      expiresAt: expect.any(Date),
    }));

    const exchanged = await controller.oauthToken({
      code: completed.code,
      clientId: 'tce-dashboard',
      redirectUri,
      codeVerifier,
    });
    const expectedChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    expect(repository.consumeOAuthCode).toHaveBeenCalledWith({
      codeHash: createHash('sha256').update(completed.code).digest('hex'),
      clientId: 'tce-dashboard',
      redirectUri,
      codeChallenge: expectedChallenge,
    });
    expect(exchanged).toEqual({
      accessToken: 'test-access-token',
      tokenType: 'Bearer',
      expiresIn: 900,
    });
    expect(jwt.issue).toHaveBeenCalledWith(user.id, user.role, undefined);
  });
});

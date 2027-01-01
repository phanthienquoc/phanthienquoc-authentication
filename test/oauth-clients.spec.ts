import { createHash } from 'node:crypto';
import { AuthController } from '../src/auth/auth.controller';
import { JwtService } from '../src/auth/jwt.service';

const TCE = { clientId: 'tce-dashboard', redirectUri: 'https://tce.mrcute.space/auth/callback' };
const DOC_TRUYEN = { clientId: 'doc-truyen', redirectUri: 'https://doctruyen.mrcute.space/auth/callback' };
const USER = { id: 'user-1', email: 'reader@example.com', role: 'USER', status: 'ACTIVE', mfaEnabled: false };
const verifier = 'v'.repeat(43);
const codeChallenge = createHash('sha256').update(verifier).digest('base64url');

describe('OAuth clients', () => {
  const originalEnv = process.env;
  let user: Record<string, unknown>;
  let controller: AuthController;
  let jwt: JwtService;

  beforeEach(() => {
    process.env = { ...originalEnv, JWT_SECRET: 's'.repeat(32), JWT_AUDIENCE: 'tce-dashboard' };
    user = { ...USER };
    jwt = new JwtService();
    let transaction: any;
    let grant: any;
    // Same rules as the database functions: bound to client and redirect URI, usable once.
    const repository = {
      createOAuthTransaction: async (input: any) => { transaction = input; return true; },
      findById: async () => user,
      issueOAuthCode: async (input: any) => {
        grant = { ...transaction, ...input };
        return { state: transaction.state, clientId: transaction.clientId, redirectUri: transaction.redirectUri };
      },
      consumeOAuthCode: async (input: any) => {
        const match = grant && ['codeHash', 'clientId', 'redirectUri', 'codeChallenge'].every((k) => grant[k] === input[k]);
        const found = match ? { userId: grant.userId, mfaVerifiedAt: grant.mfaVerifiedAt } : null;
        if (match) grant = null;
        return found;
      },
    };
    controller = new AuthController({} as any, jwt, repository as any, {} as any, {} as any, {} as any);
  });

  afterEach(() => { process.env = originalEnv; });

  const authorize = (client: typeof TCE) => controller.oauthAuthorize({
    ...client, responseType: 'code', state: 's'.repeat(32), codeChallenge, codeChallengeMethod: 'S256',
  });
  const signIn = async (client: typeof TCE) => {
    const { transactionId } = await authorize(client);
    return controller.oauthAuthorizeComplete({ transactionId }, `Bearer ${jwt.issue(USER.id, USER.role)}`);
  };
  const exchange = (client: typeof TCE, code: string) =>
    controller.oauthToken({ ...client, code, codeVerifier: verifier });

  it('still gives TCE an access token', async () => {
    const grant = await signIn(TCE);
    expect(grant.redirectUri).toBe(TCE.redirectUri);
    const result: any = await exchange(TCE, grant.code);
    expect(jwt.verify(result.accessToken).sub).toBe(USER.id);
    expect(result).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
  });

  it('gives doc-truyen the identity and no token', async () => {
    const grant = await signIn(DOC_TRUYEN);
    expect(grant.redirectUri).toBe(DOC_TRUYEN.redirectUri);
    expect(await exchange(DOC_TRUYEN, grant.code)).toEqual({
      user: { id: USER.id, email: USER.email, role: USER.role },
    });
    await expect(exchange(DOC_TRUYEN, grant.code)).rejects.toThrow('already used');
  });

  it('does not let one client redeem the code of another', async () => {
    const grant = await signIn(DOC_TRUYEN);
    await expect(exchange(TCE, grant.code)).rejects.toThrow('Invalid, expired');
  });

  it('rejects unknown clients and mixed redirect URIs', async () => {
    for (const client of [
      { clientId: 'other', redirectUri: DOC_TRUYEN.redirectUri },
      { clientId: 'doc-truyen', redirectUri: TCE.redirectUri },
      { clientId: 'tce-dashboard', redirectUri: DOC_TRUYEN.redirectUri },
      { clientId: 'doc-truyen', redirectUri: `${DOC_TRUYEN.redirectUri}/x` },
    ]) {
      await expect(authorize(client)).rejects.toThrow('not registered');
      await expect(exchange(client, 'c'.repeat(43))).rejects.toThrow('not registered');
    }
  });

  it('applies account status and MFA to doc-truyen', async () => {
    user.mfaEnabled = true;
    await expect(signIn(DOC_TRUYEN)).rejects.toThrow('MFA verification is required');
    user.mfaEnabled = false;
    const grant = await signIn(DOC_TRUYEN);
    user.status = 'SUSPENDED';
    await expect(exchange(DOC_TRUYEN, grant.code)).rejects.toThrow('Invalid credentials');
  });
});

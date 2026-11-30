import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { authorize, discover } from './oidc';

const issuer = 'https://oidc.example.test';
const config = { apiUrl: 'https://podpond.example.test/api/v1', issuer, clientId: 'podpond-desktop' };
const metadata = {
  issuer,
  authorization_endpoint: issuer + '/authorize',
  token_endpoint: issuer + '/token',
};

describe('native OIDC sign-in', () => {
  it('uses one-time state and verifies the PKCE S256 challenge on the loopback callback', async () => {
    let challenge = '';
    let callback = '';
    const fetchOidc = vi.fn(async (url: string, options?: RequestInit) => {
      if (url === issuer + '/.well-known/openid-configuration') return Response.json(metadata);
      expect(url).toBe(metadata.token_endpoint);
      const body = options?.body as URLSearchParams;
      expect(body.get('code')).toBe('local-test-code');
      expect(body.get('redirect_uri')).toBe(callback);
      expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(challenge);
      return Response.json({ token_type: 'Bearer', access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 120 });
    });
    const open = async (address: string) => {
      const url = new URL(address);
      const query = url.searchParams;
      expect(url.origin).toBe(issuer);
      expect(query.get('response_type')).toBe('code');
      expect(query.get('code_challenge_method')).toBe('S256');
      callback = query.get('redirect_uri')!;
      challenge = query.get('code_challenge')!;
      const redirect = new URL(callback);
      expect(redirect.hostname).toBe('127.0.0.1');
      redirect.search = new URLSearchParams({ code: 'invalid', state: 'wrong' }).toString();
      expect((await fetch(redirect)).status).toBe(400);
      redirect.search = new URLSearchParams({ code: 'local-test-code', state: query.get('state')! }).toString();
      expect((await fetch(redirect)).status).toBe(200);
      expect((await fetch(redirect)).status).toBe(400);
    };
    const tokens = await authorize(config, fetchOidc, open, new AbortController().signal);
    expect(tokens).toMatchObject({ access: 'fixture-access', refresh: 'fixture-refresh' });
    expect(fetchOidc).toHaveBeenCalledTimes(2);
  });

  it('rejects issuer mismatches and remote cleartext token endpoints', async () => {
    await expect(discover(config, async () => Response.json({ ...metadata, issuer: 'https://other.example.test' }))).rejects.toThrow();
    await expect(discover(config, async () => Response.json({ ...metadata, token_endpoint: 'http://oidc.example.test/token' }))).rejects.toThrow();
  });
});

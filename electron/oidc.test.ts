import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { authorize, discover, exchangeTokens, OidcAuthError } from './oidc';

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

  it('throws OidcAuthError on 400/401/403 token responses, propagates AbortSignal, and bounds JSON size', async () => {
    for (const status of [400, 401, 403]) {
      await expect(exchangeTokens(
        metadata.token_endpoint,
        new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'expired' }),
        async () => new Response('invalid_grant', { status }),
      )).rejects.toBeInstanceOf(OidcAuthError);
    }

    await expect(exchangeTokens(
      metadata.token_endpoint,
      new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'ok' }),
      async () => new Response('bad gateway', { status: 502 }),
    )).rejects.not.toBeInstanceOf(OidcAuthError);

    const ac = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const fetchWithSignal = vi.fn(async (_url: string, opts?: RequestInit) => {
      seenSignal = opts?.signal ?? undefined;
      return Response.json(metadata);
    });
    await discover(config, fetchWithSignal, ac.signal);
    expect(seenSignal).toBeDefined();
    expect(seenSignal?.aborted).toBe(false);
    ac.abort();
    expect(seenSignal?.aborted).toBe(true);

    const oversized = JSON.stringify({ ...metadata, padding: 'x'.repeat(600 * 1024) });
    await expect(discover(config, async () => new Response(oversized, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))).rejects.toThrow('大小限制');
  });
});

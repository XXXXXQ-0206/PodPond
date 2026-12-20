import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { endpoint, isLoopback, record, text } from './control-plane-protocol';
import { readBoundedJson } from './http-utils';
import type { ControlPlaneConfig } from '../src/types/controlPlane';

export type Fetch = (url: string, options?: RequestInit) => Promise<Response>;

interface Discovery {
  authorization: string;
  token: string;
}

export interface Tokens {
  access: string;
  refresh?: string;
  expiresAt: number;
}

const timeoutMs = 12_000;
const maxOidcJsonBytes = 512 * 1024;

export class OidcAuthError extends Error {
  constructor(readonly status: number, message = 'OIDC 令牌交换失败。') {
    super(message);
    this.name = 'OidcAuthError';
  }
}

function combineSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

const readOidcJson = (response: Response) => readBoundedJson(response, maxOidcJsonBytes, {
  sizeError: 'OIDC 响应超出大小限制。',
});

export async function discover(config: ControlPlaneConfig, fetch: Fetch, signal?: AbortSignal): Promise<Discovery> {
  const response = await fetch(config.issuer + '/.well-known/openid-configuration', {
    redirect: 'error', credentials: 'omit', signal: combineSignal(signal),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('无法读取 OIDC 服务配置。');
  }
  const data = record(await readOidcJson(response));
  if (data.issuer !== config.issuer) throw new Error('OIDC 发行者与配置不一致。');
  const validate = (value: unknown) => endpoint(text(value, 2_048), isLoopback(config.issuer)).href;
  return { authorization: validate(data.authorization_endpoint), token: validate(data.token_endpoint) };
}

export async function exchangeTokens(
  url: string, form: URLSearchParams, fetch: Fetch, signal?: AbortSignal,
): Promise<Tokens> {
  const response = await fetch(url, {
    method: 'POST', body: form, redirect: 'error', credentials: 'omit', signal: combineSignal(signal),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw new OidcAuthError(response.status);
    }
    throw new Error('OIDC 令牌交换失败。');
  }
  const data = record(await readOidcJson(response));
  if (typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer') {
    throw new Error('身份服务未返回 Bearer 会话。');
  }
  const lifetime = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0
    ? Math.min(data.expires_in, 24 * 3600)
    : 300;
  return {
    access: token(data.access_token),
    refresh: typeof data.refresh_token === 'string' ? token(data.refresh_token) : undefined,
    expiresAt: Date.now() + lifetime * 1000,
  };
}

export function token(value: unknown): string {
  const result = text(value, 16_384);
  if (!/^[\x21-\x7E]+$/.test(result)) throw new Error('会话凭证格式无效。');
  return result;
}

export function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    state: randomBytes(32).toString('base64url'),
  };
}

export function matchesState(value: string | null, expected: string): boolean {
  if (value === null || value.length !== expected.length) return false;
  const received = Buffer.from(value);
  const wanted = Buffer.from(expected);
  return received.length === wanted.length && timingSafeEqual(received, wanted);
}

function callbackResponse(res: ServerResponse, status: number, message: string) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'",
    'Referrer-Policy': 'no-referrer',
  });
  res.end(message);
}

export async function authorize(
  config: ControlPlaneConfig, fetch: Fetch, open: (url: string) => Promise<void>, signal: AbortSignal,
): Promise<Tokens> {
  const metadata = await discover(config, fetch, signal);
  const proof = pkce();
  let resolveCode!: (code: string) => void;
  let rejectCode!: (error: Error) => void;
  const received = new Promise<string>((resolve, reject) => { resolveCode = resolve; rejectCode = reject; });
  void received.catch(() => undefined);
  let accepted = false;
  let redirect = '';

  const server = createServer((request, response) => {
    if (!redirect || request.method !== 'GET' || request.headers.host !== new URL(redirect).host) {
      return callbackResponse(response, 404, 'PodPond callback unavailable.');
    }
    let url: URL;
    try {
      url = new URL(request.url ?? '/', redirect);
    } catch {
      return callbackResponse(response, 400, 'PodPond callback rejected.');
    }
    if (accepted || url.origin !== new URL(redirect).origin || url.pathname !== '/callback' ||
        url.searchParams.getAll('state').length !== 1 || !matchesState(url.searchParams.get('state'), proof.state)) {
      return callbackResponse(response, 400, 'PodPond callback rejected.');
    }
    const code = url.searchParams.get('code');
    if (url.searchParams.has('error') || url.searchParams.getAll('code').length !== 1 || !code || code.length > 4096) {
      accepted = true;
      callbackResponse(response, 400, 'PodPond sign-in unsuccessful.');
      rejectCode(new Error('OIDC 登录未完成。'));
      return;
    }
    accepted = true;
    callbackResponse(response, 200, 'PodPond sign-in received. Return to the desktop app.');
    resolveCode(code);
  });

  const abort = () => rejectCode(new Error('OIDC 登录已取消。'));
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => rejectCode(new Error('OIDC 登录超时。')), 180_000);
  try {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    redirect = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/callback';
    const authorization = new URL(metadata.authorization);
    authorization.search = new URLSearchParams({
      response_type: 'code', client_id: config.clientId, redirect_uri: redirect,
      scope: 'openid profile offline_access', state: proof.state,
      code_challenge: proof.challenge, code_challenge_method: 'S256',
    }).toString();
    signal.throwIfAborted();
    await open(authorization.href);
    const code = await received;
    signal.throwIfAborted();
    return await exchangeTokens(metadata.token, new URLSearchParams({
      grant_type: 'authorization_code', client_id: config.clientId, redirect_uri: redirect,
      code, code_verifier: proof.verifier,
    }), fetch, signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  }
}

import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

const BLOCKED_HOSTNAMES = new Set(['localhost', 'localhost.localdomain', 'metadata.google.internal']);

function isPrivateIp(address: string): boolean {
  if (net.isIPv4(address)) {
    const octets = address.split('.').map(Number);
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 0) || (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(address)) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith('::ffff:')) return isPrivateIp(normalized.slice(7));
    return normalized === '::' || normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd') ||
      normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb') ||
      normalized.startsWith('ff') || normalized.startsWith('::ffff:127.') || normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:192.168.');
  }
  return true;
}

export function isSafeRemoteUrlSyntax(value: string): boolean {
  try {
    const parsed = new URL(value);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
    if (parsed.port && !['80', '443'].includes(parsed.port)) return false;
    if (BLOCKED_HOSTNAMES.has(hostname) || net.isIP(hostname)) return !isPrivateIp(hostname);
    return hostname.length > 0 && !hostname.endsWith('.internal') && !hostname.endsWith('.local');
  } catch {
    return false;
  }
}

export async function assertSafeRemoteUrl(value: string): Promise<URL> {
  const parsed = new URL(value);
  if (!isSafeRemoteUrlSyntax(parsed.toString())) throw new Error('Remote URL is not allowed');
  const addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateIp(address))) {
    throw new Error('Remote URL resolves to a private or reserved network');
  }
  return parsed;
}

export interface SafeRemoteTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

/** Resolve once and return the exact public address that the request must use. */
export async function resolveSafeRemoteUrl(value: string): Promise<SafeRemoteTarget> {
  const url = new URL(value);
  if (!isSafeRemoteUrlSyntax(url.toString())) throw new Error('Remote URL is not allowed');
  const addresses = await dns.lookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateIp(address))) throw new Error('Remote URL resolves to a private or reserved network');
  const target = addresses[0];
  return { url, address: target.address, family: target.family as 4 | 6 };
}

/**
 * Fetch a website using the address validated above. Node's default fetch can
 * perform a fresh DNS lookup after validation; this request pins the socket
 * to the validated address while retaining the original hostname for TLS and
 * virtual-host routing. Redirects remain manual and must be validated by the
 * caller before a subsequent request.
 */
export async function safeRemoteFetch(value: string, init: RequestInit = {}): Promise<Response> {
  const target = await resolveSafeRemoteUrl(value);
  const requestUrl = target.url;
  const transport = requestUrl.protocol === 'https:' ? https : http;
  const headers = new Headers(init.headers || {});
  if (!headers.has('host')) headers.set('host', requestUrl.host);

  return await new Promise<Response>((resolve, reject) => {
    const request = transport.request({
      protocol: requestUrl.protocol,
      hostname: target.address,
      port: requestUrl.port || (requestUrl.protocol === 'https:' ? 443 : 80),
      path: `${requestUrl.pathname || '/'}${requestUrl.search}`,
      method: init.method || 'GET',
      headers: Object.fromEntries(headers.entries()),
      ...(requestUrl.protocol === 'https:' ? { servername: requestUrl.hostname } : {}),
      lookup: (_hostname: string, _options: unknown, callback: (error: Error | null, address?: string, family?: number) => void) => callback(null, target.address, target.family),
    } as any, (response) => {
      const body = Readable.toWeb(response as any) as any;
      const wrapped = new Response(body, {
        status: response.statusCode || 0,
        statusText: response.statusMessage || '',
        headers: response.headers as Record<string, string>,
      });
      // WHATWG Response does not expose a URL in ResponseInit. Preserve the
      // validated request URL explicitly so callers do not misclassify HTTPS
      // after redirects or non-2xx responses.
      Object.defineProperty(wrapped, 'url', { value: requestUrl.toString(), enumerable: true });
      resolve(wrapped);
    });

    const signal = init.signal;
    const abort = () => request.destroy(new Error('Remote request aborted'));
    if (signal) {
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      request.once('close', () => signal.removeEventListener('abort', abort));
    }
    request.once('error', reject);
    if (init.body) request.write(typeof init.body === 'string' ? init.body : String(init.body));
    request.end();
  });
}

/** Convert a validated target into a Playwright URL while preserving Host. */
export function pinnedPlaywrightRequest(target: SafeRemoteTarget): { url: string; headers: Record<string, string> } {
  const pinned = new URL(target.url.toString());
  pinned.hostname = target.address;
  return { url: pinned.toString(), headers: { Host: target.url.host } };
}

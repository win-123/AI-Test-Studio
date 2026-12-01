import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import type { ReplayPolicy, ReplayRequest, ReplayResponse } from './types.js';
import { ReplayPolicyError } from './types.js';

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_HEADERS = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key)$/i;

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return true;
  const [first = -1, second = -1, third = -1] = parts;
  return first === 0 || first === 10 || first === 127 || first >= 224 ||
    (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) || (first === 100 && second >= 64 && second <= 127) ||
    (first === 192 && second === 0 && third === 0) || (first === 198 && (second === 18 || second === 19));
}

function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !isPrivateIPv4(address);
  if (family === 6) {
    const value = address.toLowerCase();
    if (value === '::1' || value === '::' || value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe8') || value.startsWith('fe9') || value.startsWith('fea') || value.startsWith('feb') || value.startsWith('ff')) return false;
    if (value.startsWith('::ffff:')) return isPublicAddress(value.slice(7));
    return true;
  }
  return false;
}

function normalizeOrigin(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ReplayPolicyError(`Invalid origin: ${raw}`); }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new ReplayPolicyError(`Allowed origin must not contain credentials, path, query or fragment: ${raw}`);
  }
  return url.origin;
}

function assertAllowed(url: URL, policy: ReplayPolicy): void {
  if (url.username || url.password) throw new ReplayPolicyError('URL userinfo is not allowed');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && policy.allowHttp === true)) {
    throw new ReplayPolicyError('Only HTTPS is allowed; HTTP requires explicit opt-in');
  }
  if (!policy.allowedOrigins.map(normalizeOrigin).includes(url.origin)) {
    throw new ReplayPolicyError(`Origin is not in the user-approved allowlist: ${url.origin}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ReplayPolicyError('Local and internal hostnames are blocked by default');
  }
  if (isIP(host) && !isPublicAddress(host)) throw new ReplayPolicyError('Private or special-use IP address is blocked');
}

async function resolvePublic(hostname: string): Promise<string> {
  if (isIP(hostname)) {
    if (!isPublicAddress(hostname)) throw new ReplayPolicyError('Private or special-use IP address is blocked');
    return hostname;
  }
  const records = await lookup(hostname, { all: true, verbatim: true });
  if (records.length === 0 || records.some((record) => !isPublicAddress(record.address))) {
    throw new ReplayPolicyError('DNS resolved to a private or special-use address');
  }
  // Pin the connection to one of the validated addresses to reduce DNS-rebinding risk.
  const firstRecord = records[0];
  if (!firstRecord) throw new ReplayPolicyError('DNS lookup returned no usable address');
  return firstRecord.address;
}

function safeHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const output: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    output[name] = SENSITIVE_HEADERS.test(name) ? '[REDACTED]' : Array.isArray(value) ? value.join(', ') : value;
  }
  return output;
}

function sendOnce(url: URL, request: ReplayRequest, policy: ReplayPolicy, signal: AbortSignal): Promise<{ status: number; statusText: string; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise(async (resolve, reject) => {
    try {
      const pinnedAddress = await resolvePublic(url.hostname.replace(/^\[|\]$/g, ''));
      if (signal.aborted) throw signal.reason ?? new Error('Aborted');
      const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const req = transport(url, {
        method: request.method.toUpperCase(),
        headers: request.headers,
        signal,
        lookup: (_hostname: string, _options: unknown, callback: (error: NodeJS.ErrnoException | null, address: string, family: number) => void) => callback(null, pinnedAddress, isIP(pinnedAddress)),
        servername: isIP(url.hostname) ? undefined : url.hostname,
      }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const limit = policy.maxResponseBytes ?? 2 * 1024 * 1024;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            req.destroy(new ReplayPolicyError(`Response exceeded ${limit} byte limit`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? '',
          headers: res.headers,
          body: Buffer.concat(chunks),
        }));
        res.on('error', reject);
      });
      req.setTimeout(policy.timeoutMs ?? 15_000, () => req.destroy(new Error('Request timed out')));
      req.on('error', reject);
      if (request.body !== undefined && !['GET', 'HEAD'].includes(request.method.toUpperCase())) req.write(request.body);
      req.end();
    } catch (error) { reject(error); }
  });
}

/**
 * Host-process HTTP replay. Renderer code must call a narrow Host IPC command,
 * never this module directly. Redirects are manual and restricted to same-origin.
 */
export async function replayHttpRequest(request: ReplayRequest, policy: ReplayPolicy, signal: AbortSignal): Promise<ReplayResponse> {
  const started = performance.now();
  let current: URL;
  try { current = new URL(request.url); } catch { throw new ReplayPolicyError('Request URL is invalid'); }
  assertAllowed(current, policy);
  const initialOrigin = current.origin;
  const maxRedirects = policy.maxRedirects ?? 3;
  let result: Awaited<ReturnType<typeof sendOnce>> | undefined;
  let currentRequest = { ...request };

  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    assertAllowed(current, policy);
    result = await sendOnce(current, currentRequest, policy, signal);
    const location = result.headers.location;
    if (!REDIRECT_CODES.has(result.status) || !location) break;
    if (redirect === maxRedirects) throw new ReplayPolicyError('Redirect limit exceeded');
    const next = new URL(location, current);
    if (next.origin !== initialOrigin) throw new ReplayPolicyError('Cross-origin redirects are blocked');
    if (result.status === 303 || ((result.status === 301 || result.status === 302) && currentRequest.method.toUpperCase() === 'POST')) {
      currentRequest = {
        id: currentRequest.id,
        method: 'GET',
        url: currentRequest.url,
        ...(currentRequest.headers !== undefined ? { headers: currentRequest.headers } : {}),
        ...(currentRequest.expectedStatus !== undefined ? { expectedStatus: currentRequest.expectedStatus } : {}),
      };
    }
    current = next;
  }

  if (!result) throw new Error('Request did not produce a response');
  const assertion = request.expectedStatus === undefined ? undefined : {
    expected: request.expectedStatus,
    actual: result.status,
    passed: result.status === request.expectedStatus,
  };
  return {
    requestId: request.id,
    url: current.toString(),
    status: result.status,
    statusText: result.statusText,
    headers: safeHeaders(result.headers),
    bodyText: result.body.toString('utf8'),
    durationMs: Math.round(performance.now() - started),
    passed: assertion?.passed ?? (result.status >= 200 && result.status < 400),
    ...(assertion ? { assertion } : {}),
  };
}

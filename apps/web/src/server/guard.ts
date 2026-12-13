/**
 * ClipMik has no authentication in M1, so the only protection is that the
 * server binds to 127.0.0.1. Two browser-based attacks still reach a loopback
 * server and are blocked here:
 *
 * - DNS rebinding: a hostile site re-points its own hostname at 127.0.0.1 and
 *   reads responses same-origin. Rejected by requiring a loopback Host header.
 * - Cross-site requests: a hostile page submits a form or fetch to
 *   http://127.0.0.1. Rejected by requiring a same-host Origin (when sent) on
 *   state-changing methods.
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function hostnameOf(host: string): string {
  // Strip the port; keep bracketed IPv6 literals intact.
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? host : host.slice(0, end + 1);
  }
  const colon = host.lastIndexOf(':');
  return (colon === -1 ? host : host.slice(0, colon)).toLowerCase();
}

export function isLoopbackHost(host: string | null): boolean {
  return host !== null && LOOPBACK_HOSTS.has(hostnameOf(host.trim()));
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export type GuardVerdict = { ok: true } | { ok: false; status: number; reason: string };

export function checkRequest(input: {
  method: string;
  host: string | null;
  origin: string | null;
}): GuardVerdict {
  if (!isLoopbackHost(input.host)) {
    return { ok: false, status: 421, reason: 'Host is not a loopback address' };
  }
  if (!SAFE_METHODS.has(input.method.toUpperCase()) && input.origin !== null) {
    let originHost: string;
    try {
      originHost = new URL(input.origin).host;
    } catch {
      return { ok: false, status: 403, reason: 'Invalid Origin' };
    }
    if (originHost.toLowerCase() !== (input.host ?? '').toLowerCase()) {
      return { ok: false, status: 403, reason: 'Cross-origin request refused' };
    }
  }
  return { ok: true };
}

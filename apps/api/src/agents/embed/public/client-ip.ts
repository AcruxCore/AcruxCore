import type { Request } from 'express';

/** Loopback and private ranges: a peer here is our own reverse proxy (nginx, the Vite dev proxy). */
const PROXY_PEER = /^(?:::ffff:)?(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)|^::1$|^f[cd][0-9a-f]{2}:/i;

/**
 * The visitor's IP address, for the widget's per-visitor limit.
 *
 * nginx sets `X-Real-IP` to the client address it resolved, overwriting whatever the
 * client sent. The header is trusted only when the TCP peer is a loopback or private
 * address, i.e. a proxy in front of the API; a client that reaches the API directly cannot
 * pick its own limit key by sending the header.
 *
 * @param req - The request.
 * @returns The client IP, or `unknown` when the socket has none.
 */
export function clientIp(req: Request): string {
  const peer = req.socket.remoteAddress ?? '';
  const header = req.get('x-real-ip')?.trim();
  if (header && PROXY_PEER.test(peer)) return header;
  return peer || 'unknown';
}

/**
 * The key the per-visitor limit counts under for an address.
 *
 * An IPv4 address counts alone. An IPv6 address counts under its /64, because one
 * subscriber or one server is usually given a whole /64 and can pick any address inside it;
 * keyed on the full address, each new address would get a fresh limit.
 *
 * @param ip - An address as {@link clientIp} returns it.
 * @returns The IPv4 address, `<first four groups>::/64` for IPv6, or the input unchanged
 *   when it is neither.
 */
export function limitKeyForIp(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (!ip.includes(':')) return ip;
  const [head = '', tail = ''] = ip.toLowerCase().split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = ip.includes('::') ? (tail ? tail.split(':') : []) : [];
  const groups = ip.includes('::')
    ? [...headGroups, ...Array(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill('0'), ...tailGroups]
    : headGroups;
  if (groups.length !== 8) return ip;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

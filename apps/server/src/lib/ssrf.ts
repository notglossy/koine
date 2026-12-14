/**
 * SSRF defence primitives.
 *
 * Two jobs:
 *   1. Classify an IP address as safe-to-connect or blocked.
 *   2. Match a hostname against the admin's allowlist patterns.
 *
 * The classification is intentionally conservative: cloud metadata endpoints
 * and link-local space are blocked even when the admin has opted into
 * internal addresses, because "allow my LAN" is never a request to "allow the
 * instance metadata service".
 *
 * See ADR 9 in docs/architecture.md. The connect-time pinning that closes the
 * DNS-rebinding race lives in guarded-fetch.ts.
 */
import net from 'node:net';
import dns from 'node:dns/promises';

export class BlockedUrlError extends Error {
  constructor(
    /** Machine-readable reason, safe to show in the UI and audit log. */
    public readonly reason: string,
    message?: string,
  ) {
    super(message ?? reason);
    this.name = 'BlockedUrlError';
  }
}

// ─── IPv4 ────────────────────────────────────────────────────────────────

type V4 = [number, number, number, number];

function parseV4(ip: string): V4 | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : Number.NaN));
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function v4ToInt(v: V4): number {
  return ((v[0] << 24) >>> 0) + (v[1] << 16) + (v[2] << 8) + v[3];
}

/** Ranges that are never routable to a legitimate public MCP server. */
const V4_RANGES: ReadonlyArray<{ base: V4; bits: number; kind: 'always' | 'internal'; label: string }> = [
  { base: [0, 0, 0, 0], bits: 8, kind: 'always', label: 'unspecified address' },
  { base: [10, 0, 0, 0], bits: 8, kind: 'internal', label: 'private address' },
  { base: [100, 64, 0, 0], bits: 10, kind: 'internal', label: 'carrier-grade NAT address' },
  { base: [127, 0, 0, 0], bits: 8, kind: 'internal', label: 'loopback address' },
  { base: [169, 254, 0, 0], bits: 16, kind: 'always', label: 'link-local/metadata address' },
  { base: [172, 16, 0, 0], bits: 12, kind: 'internal', label: 'private address' },
  { base: [192, 0, 0, 0], bits: 24, kind: 'always', label: 'reserved range' },
  { base: [192, 0, 2, 0], bits: 24, kind: 'always', label: 'documentation range' },
  { base: [192, 168, 0, 0], bits: 16, kind: 'internal', label: 'private address' },
  { base: [198, 18, 0, 0], bits: 15, kind: 'always', label: 'benchmark range' },
  { base: [198, 51, 100, 0], bits: 24, kind: 'always', label: 'documentation range' },
  { base: [203, 0, 113, 0], bits: 24, kind: 'always', label: 'documentation range' },
  { base: [224, 0, 0, 0], bits: 4, kind: 'always', label: 'multicast address' },
  { base: [240, 0, 0, 0], bits: 4, kind: 'always', label: 'reserved range' },
];

function classifyV4(ip: string, allowInternal: boolean): string | null {
  const v = parseV4(ip);
  if (!v) return 'malformed IPv4 address';
  const value = v4ToInt(v);
  for (const range of V4_RANGES) {
    const base = v4ToInt(range.base);
    const mask = range.bits === 0 ? 0 : (~0 << (32 - range.bits)) >>> 0;
    if ((value & mask) === (base & mask)) {
      if (range.kind === 'always') return range.label;
      if (!allowInternal) return range.label;
    }
  }
  return null;
}

// ─── IPv6 ────────────────────────────────────────────────────────────────

/** Expand an IPv6 address to eight 16-bit words, handling `::` and embedded IPv4. */
function parseV6(ip: string): number[] | null {
  const clean = ip.split('%')[0] ?? ip;
  if (!net.isIPv6(clean)) return null;

  let text = clean;
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseV4(tail);
    if (!v4) return null;
    text = `${text.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }

  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tailParts = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tailParts.length;
  if (halves.length === 1 && head.length !== 8) return null;
  if (missing < 0) return null;

  const words = [
    ...head,
    ...Array<string>(halves.length === 2 ? missing : 0).fill('0'),
    ...tailParts,
  ];
  if (words.length !== 8) return null;

  const nums = words.map((w) => (/^[0-9a-f]{1,4}$/i.test(w) ? Number.parseInt(w, 16) : Number.NaN));
  return nums.some(Number.isNaN) ? null : nums;
}

function classifyV6(ip: string, allowInternal: boolean): string | null {
  const w = parseV6(ip);
  if (!w) return 'malformed IPv6 address';

  const [w0, w1, w2, w3, w4, w5, w6, w7] = w as [number, number, number, number, number, number, number, number];

  if (w.every((x) => x === 0)) return 'unspecified address';
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && w7 === 1) {
    return allowInternal ? null : 'loopback address';
  }

  // ::ffff:a.b.c.d — IPv4-mapped; classify the embedded IPv4.
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    const embedded = [w6 >> 8, w6 & 0xff, w7 >> 8, w7 & 0xff].join('.');
    return classifyV4(embedded, allowInternal);
  }

  // 64:ff9b::/96 — NAT64; same treatment.
  if (w0 === 0x64 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    const embedded = [w6 >> 8, w6 & 0xff, w7 >> 8, w7 & 0xff].join('.');
    return classifyV4(embedded, allowInternal);
  }

  // fd00:ec2::254 — AWS IPv6 instance metadata. Never allowed.
  if (w0 === 0xfd00 && w1 === 0x0ec2 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && w7 === 0x0254) {
    return 'cloud metadata endpoint';
  }

  if ((w0 & 0xfe00) === 0xfc00) return allowInternal ? null : 'unique local address';
  if ((w0 & 0xffc0) === 0xfe80) return 'link-local address';

  return null;
}

/**
 * True when the address is in a non-public range (private, loopback, CGNAT,
 * ULA, link-local, reserved, ...). Used to decide HTTPS enforcement: internal
 * destinations may use http only when the admin opted in, public ones may not.
 */
export function isInternalAddress(ip: string): boolean {
  return classifyIp(ip, false) !== null;
}

/** Returns a block reason, or null when the address may be contacted. */
export function classifyIp(ip: string, allowInternal: boolean): string | null {
  if (net.isIPv4(ip)) return classifyV4(ip, allowInternal);
  if (net.isIPv6(ip)) return classifyV6(ip, allowInternal);
  return 'not an IP address';
}

// ─── Host resolution ─────────────────────────────────────────────────────

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/**
 * Resolve every A/AAAA record. Every returned address must pass
 * classification before the caller connects — checking only the first
 * address is a common and exploitable mistake.
 */
export async function resolveAll(hostname: string): Promise<ResolvedAddress[]> {
  if (net.isIP(hostname)) {
    return [{ address: hostname, family: net.isIPv4(hostname) ? 4 : 6 }];
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
}

// ─── Allowlist matching ──────────────────────────────────────────────────

/**
 * Match a hostname against allowlist patterns (ADR 9).
 *
 *   example.com      exact hostname only
 *   *.example.com    subdomains, and NOT the apex
 *   *                rejected — a bare wildcard is not an allowlist
 *
 * Ports are ignored: the policy governs destinations, not ports.
 */
export function domainMatches(hostname: string, pattern: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  const pat = pattern.trim().toLowerCase().replace(/\.$/, '');
  if (!host || !pat || pat === '*') return false;
  if (pat.startsWith('*.')) {
    const base = pat.slice(2);
    if (!base) return false;
    return host !== base && host.endsWith(`.${base}`);
  }
  return host === pat;
}

export function anyDomainMatches(hostname: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => domainMatches(hostname, p));
}

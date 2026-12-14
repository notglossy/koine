/**
 * SSRF classification and allowlist matching.
 *
 * These are the tests that matter most in the repo: a regression here is a
 * security bug, not a cosmetic one.
 */
import { describe, expect, it } from 'vitest';
import { classifyIp, domainMatches, anyDomainMatches } from '../ssrf.js';

describe('IPv4 classification', () => {
  it('blocks loopback unless internal addresses are allowed', () => {
    expect(classifyIp('127.0.0.1', false)).toBe('loopback address');
    expect(classifyIp('127.0.0.1', true)).toBeNull();
  });

  it('blocks RFC1918 unless internal addresses are allowed', () => {
    expect(classifyIp('10.1.2.3', false)).toBe('private address');
    expect(classifyIp('172.16.5.4', false)).toBe('private address');
    expect(classifyIp('192.168.1.1', false)).toBe('private address');
    expect(classifyIp('10.1.2.3', true)).toBeNull();
  });

  it('always blocks the cloud metadata endpoint', () => {
    expect(classifyIp('169.254.169.254', false)).toBe('link-local/metadata address');
    expect(classifyIp('169.254.169.254', true)).toBe('link-local/metadata address');
  });

  it('allows public addresses', () => {
    expect(classifyIp('8.8.8.8', false)).toBeNull();
    expect(classifyIp('1.1.1.1', false)).toBeNull();
  });

  it('blocks CGNAT and reserved ranges', () => {
    expect(classifyIp('100.64.0.1', false)).toBe('carrier-grade NAT address');
    expect(classifyIp('0.0.0.0', false)).toBe('unspecified address');
    expect(classifyIp('224.0.0.1', false)).toBe('multicast address');
  });
});

describe('IPv6 classification', () => {
  it('blocks ::1 unless internal addresses are allowed', () => {
    expect(classifyIp('::1', false)).toBe('loopback address');
    expect(classifyIp('::1', true)).toBeNull();
  });

  it('unwraps IPv4-mapped addresses', () => {
    expect(classifyIp('::ffff:169.254.169.254', false)).toBe('link-local/metadata address');
    expect(classifyIp('::ffff:127.0.0.1', false)).toBe('loopback address');
    expect(classifyIp('::ffff:8.8.8.8', false)).toBeNull();
  });

  it('unwraps NAT64 addresses', () => {
    // 64:ff9b::169.254.169.254
    expect(classifyIp('64:ff9b::a9fe:a9fe', false)).toBe('link-local/metadata address');
  });

  it('always blocks the AWS IPv6 metadata endpoint', () => {
    expect(classifyIp('fd00:ec2::254', true)).toBe('cloud metadata endpoint');
  });

  it('blocks link-local and unique-local IPv6', () => {
    expect(classifyIp('fe80::1', true)).toBe('link-local address');
    expect(classifyIp('fd12:3456::1', false)).toBe('unique local address');
    expect(classifyIp('fd12:3456::1', true)).toBeNull();
  });

  it('allows public IPv6', () => {
    expect(classifyIp('2606:4700:4700::1111', false)).toBeNull();
  });
});

describe('allowlist matching', () => {
  it('matches exact hostnames only', () => {
    expect(domainMatches('mcp.example.com', 'mcp.example.com')).toBe(true);
    expect(domainMatches('evil-mcp.example.com', 'mcp.example.com')).toBe(false);
    expect(domainMatches('example.com', 'mcp.example.com')).toBe(false);
  });

  it('treats *. as subdomains, not the apex', () => {
    expect(domainMatches('a.example.com', '*.example.com')).toBe(true);
    expect(domainMatches('a.b.example.com', '*.example.com')).toBe(true);
    expect(domainMatches('example.com', '*.example.com')).toBe(false);
  });

  it('rejects a bare wildcard', () => {
    expect(domainMatches('anything.com', '*')).toBe(false);
  });

  it('is case- and trailing-dot-insensitive', () => {
    expect(domainMatches('MCP.Example.COM.', 'mcp.example.com')).toBe(true);
  });

  it('anyDomainMatches is a clean OR', () => {
    expect(anyDomainMatches('mcp.example.com', ['nope.com', 'mcp.example.com'])).toBe(true);
    expect(anyDomainMatches('mcp.example.com', ['nope.com'])).toBe(false);
  });
});

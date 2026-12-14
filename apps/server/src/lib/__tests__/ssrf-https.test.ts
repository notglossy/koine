import { describe, expect, it } from 'vitest';
import { classifyIp, isInternalAddress } from '../ssrf.js';

describe('internal vs external address classification', () => {
  it('treats RFC1918 and loopback as internal', () => {
    expect(isInternalAddress('192.168.1.5')).toBe(true);
    expect(isInternalAddress('127.0.0.1')).toBe(true);
    expect(isInternalAddress('10.0.0.3')).toBe(true);
  });

  it('treats public addresses as external', () => {
    expect(isInternalAddress('93.184.216.34')).toBe(false);
    expect(isInternalAddress('8.8.8.8')).toBe(false);
  });

  it('treats link-local/metadata as blocked (never internal-allowed)', () => {
    expect(classifyIp('169.254.169.254', true)).not.toBeNull();
  });
});

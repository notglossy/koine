import { describe, expect, it } from 'vitest';
import { decryptForDek, encryptForDek, newUserDek, unwrapUserDek } from '../crypto.js';

describe('credential encryption', () => {
  it('round-trips a secret through the user DEK', () => {
    const { dek, wrapped } = newUserDek();
    const blob = encryptForDek(dek, 'sk-secret-value');
    expect(blob).not.toContain('sk-secret-value');
    expect(decryptForDek(unwrapUserDek(wrapped), blob)).toBe('sk-secret-value');
  });

  it('produces a different ciphertext each time (random IV)', () => {
    const { dek } = newUserDek();
    expect(encryptForDek(dek, 'same')).not.toBe(encryptForDek(dek, 'same'));
  });

  it('fails closed on tampered ciphertext', () => {
    const { dek } = newUserDek();
    const blob = Buffer.from(encryptForDek(dek, 'value'), 'base64');
    const last = blob.length - 1;
    blob[last] = (blob[last] ?? 0) ^ 0xff;
    expect(() => decryptForDek(dek, blob.toString('base64'))).toThrow();
  });

  it('does not decrypt with another user key', () => {
    const a = newUserDek();
    const b = newUserDek();
    const blob = encryptForDek(a.dek, 'value');
    expect(() => decryptForDek(b.dek, blob)).toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import { decideProviderKeyAction, type ExistingProviderKey } from '../provider-key.js';

const existing: ExistingProviderKey = {
  apiKeyEnc: 'ciphertext',
  createdBy: 'user-1',
  decryptable: true,
};

describe('provider key update decisions', () => {
  it('sets a new key when one is provided', () => {
    expect(decideProviderKeyAction(existing, { apiKey: 'sk-new' })).toEqual({ kind: 'set' });
  });

  it('preserves the existing key when apiKey is omitted', () => {
    expect(decideProviderKeyAction(existing, {})).toEqual({
      kind: 'preserve',
      apiKeyEnc: 'ciphertext',
      createdBy: 'user-1',
    });
  });

  it('preserves the existing key when apiKey is empty', () => {
    expect(decideProviderKeyAction(existing, { apiKey: '' }).kind).toBe('preserve');
  });

  it('does not preserve an undecryptable key', () => {
    const broken: ExistingProviderKey = { apiKeyEnc: 'ciphertext', createdBy: 'user-1', decryptable: false };
    expect(decideProviderKeyAction(broken, {})).toEqual({ kind: 'none' });
  });

  it('does not preserve when the creator row is gone', () => {
    const orphaned: ExistingProviderKey = { apiKeyEnc: 'ciphertext', createdBy: null, decryptable: true };
    expect(decideProviderKeyAction(orphaned, {})).toEqual({ kind: 'none' });
  });

  it('clears explicitly', () => {
    expect(decideProviderKeyAction(existing, { clearApiKey: true })).toEqual({ kind: 'clear' });
  });

  it('has no key to preserve on a fresh instance', () => {
    expect(decideProviderKeyAction(null, {})).toEqual({ kind: 'none' });
  });
});

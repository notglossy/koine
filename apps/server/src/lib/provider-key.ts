/**
 * Decision logic for updating the stored provider API key.
 *
 * Kept pure (no DB or crypto) so the preserve/set/clear rules are unit-testable.
 * The caller supplies facts about the existing row; this module only decides
 * what should happen to the key.
 */

export interface ExistingProviderKey {
  /** Encrypted key already stored, if any. */
  apiKeyEnc: string | null;
  /** User who created the row (their DEK can decrypt apiKeyEnc). */
  createdBy: string | null;
  /** True when the stored key can actually be decrypted with createdBy's DEK. */
  decryptable: boolean;
}

export type ProviderKeyAction =
  | { kind: 'set' }
  | { kind: 'clear' }
  | { kind: 'preserve'; apiKeyEnc: string; createdBy: string }
  | { kind: 'none' };

/**
 * Decide what to do with the stored key for a provider update.
 *
 * - A non-empty apiKey -> store the new key.
 * - clearApiKey -> delete the stored key.
 * - Otherwise (apiKey omitted/empty) -> preserve the existing key only when it
 *   exists and is still decryptable. This fixes the bug where editing the base
 *   URL or model silently deleted the stored API key.
 */
export function decideProviderKeyAction(
  existing: ExistingProviderKey | null,
  input: { apiKey?: string; clearApiKey?: boolean },
): ProviderKeyAction {
  const hasNewKey = typeof input.apiKey === 'string' && input.apiKey.length > 0;
  if (hasNewKey) return { kind: 'set' };
  if (input.clearApiKey === true) return { kind: 'clear' };
  if (existing?.apiKeyEnc && existing.createdBy && existing.decryptable) {
    return { kind: 'preserve', apiKeyEnc: existing.apiKeyEnc, createdBy: existing.createdBy };
  }
  return { kind: 'none' };
}

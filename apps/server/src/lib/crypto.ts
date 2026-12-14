/**
 * Credential encryption.
 *
 * Two layers, per ADR 10:
 *   - each user has their own data-encryption key (DEK);
 *   - the DEK is wrapped by a master key-encryption key (KEK) that lives in
 *     the environment, not in the database.
 *
 * Consequence: dumping the database does not yield usable secrets, and
 * deleting a user destroys their key, which crypto-shreds anything they
 * stored (ADR 10's motivation for per-user DEKs).
 *
 * Format of every encrypted blob: base64(iv || authTag || ciphertext).
 */
import crypto from 'node:crypto';
import { env } from '../env.js';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

const MASTER_KEY = Buffer.from(env.KOINE_MASTER_KEY, 'base64');
if (MASTER_KEY.length !== KEY_BYTES) {
  throw new Error('KOINE_MASTER_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');
}

function seal(key: Buffer, plaintext: Buffer): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function open(key: Buffer, blob: string): Buffer {
  const buf = Buffer.from(blob, 'base64');
  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = buf.subarray(IV_BYTES + TAG_BYTES);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** Generate a fresh per-user DEK and its wrapped form for storage. */
export function newUserDek(): { dek: Buffer; wrapped: string } {
  const dek = crypto.randomBytes(KEY_BYTES);
  return { dek, wrapped: seal(MASTER_KEY, dek) };
}

/** Recover a user's DEK from `users.dek_wrapped`. */
export function unwrapUserDek(wrapped: string): Buffer {
  const dek = open(MASTER_KEY, wrapped);
  if (dek.length !== KEY_BYTES) throw new Error('corrupt wrapped DEK');
  return dek;
}

export function encryptForDek(dek: Buffer, plaintext: string): string {
  return seal(dek, Buffer.from(plaintext, 'utf8'));
}

export function decryptForDek(dek: Buffer, blob: string): string {
  return open(dek, blob).toString('utf8');
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

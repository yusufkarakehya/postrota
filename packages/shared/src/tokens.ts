import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Plain SHA-256 is enough here: tokens carry 256 random bits, unlike passwords. */
export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export const generateToken = (): string => randomBytes(32).toString('base64url');

const API_KEY_PATTERN = /^btg_([0-9a-f]{16})_([0-9a-f]{64})$/;

export interface GeneratedApiKey {
  key: string;
  publicId: string;
  hash: string;
}

export function generateApiKey(): GeneratedApiKey {
  const publicId = randomBytes(8).toString('hex');
  const key = `btg_${publicId}_${randomBytes(32).toString('hex')}`;
  return { key, publicId, hash: hashToken(key) };
}

export const parseApiKeyPublicId = (key: string): string | null =>
  API_KEY_PATTERN.exec(key)?.[1] ?? null;

export function tokenMatchesHash(token: string, hash: string): boolean {
  const actual = Buffer.from(hashToken(token), 'hex');
  const expected = Buffer.from(hash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

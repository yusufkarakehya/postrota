import { describe, expect, it } from 'vitest';
import { generateApiKey, parseApiKeyPublicId, tokenMatchesHash } from './tokens.js';

describe('API keys', () => {
  it('round-trips a generated key', () => {
    const { key, publicId, hash } = generateApiKey();
    expect(parseApiKeyPublicId(key)).toBe(publicId);
    expect(tokenMatchesHash(key, hash)).toBe(true);
    expect(hash).not.toContain(key);
  });

  it('rejects another key and malformed input', () => {
    const { key, hash } = generateApiKey();
    expect(tokenMatchesHash(generateApiKey().key, hash)).toBe(false);
    expect(tokenMatchesHash(key, 'zz')).toBe(false);
    for (const bad of ['', 'prt_', `${key}x`, ` ${key}`, key.replace('prt', 'sk')]) {
      expect(parseApiKeyPublicId(bad)).toBeNull();
    }
  });
});

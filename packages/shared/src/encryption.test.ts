import { describe, expect, it } from 'vitest';
import { Keyring } from './encryption.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

describe('Keyring', () => {
  it('round-trips and keeps old versions readable after rotation', () => {
    const old = new Keyring(`1:${A}`).encrypt({ apiKey: 'secret' }, 'provider:1');
    const rotated = new Keyring(`1:${A},2:${B}`);
    expect(rotated.decrypt(old, 'provider:1')).toEqual({ apiKey: 'secret' });
    expect(rotated.encrypt('x', 'c').keyVersion).toBe(2);
    expect(Buffer.from(old.ciphertext).toString('latin1')).not.toContain('secret');
  });

  it('rejects another record, tampering, unknown versions and malformed keys', () => {
    const ring = new Keyring(`1:${A}`);
    const value = ring.encrypt('secret', 'provider:1');
    expect(() => ring.decrypt(value, 'provider:2')).toThrow();
    expect(() => new Keyring(`2:${B}`).decrypt(value, 'provider:1')).toThrow(/version 1/);
    value.ciphertext[value.ciphertext.length - 1]! ^= 1;
    expect(() => ring.decrypt(value, 'provider:1')).toThrow();
    for (const bad of ['', A, `0:${A}`, '1:abc']) expect(() => new Keyring(bad)).toThrow();
  });
});

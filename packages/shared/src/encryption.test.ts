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

  it('encrypts bytes without changing them', () => {
    const ring = new Keyring(`1:${'a'.repeat(64)}`);
    const bytes = Buffer.from([0, 255, 128, 10]);
    expect(ring.decryptBytes(ring.encryptBytes(bytes, 'x'), 'x')).toEqual(bytes);
  });

  it('recognizes a text by its fingerprint, also after a new key was added', () => {
    const old = new Keyring(`1:${'a'.repeat(64)}`);
    const both = new Keyring(`1:${'a'.repeat(64)},2:${'b'.repeat(64)}`);
    const fingerprint = old.fingerprint('code 1234');
    expect(both.hasFingerprint('code 1234', fingerprint)).toBe(true);
    expect(both.hasFingerprint('code 1235', fingerprint)).toBe(false);
    // Without the key, trying all codes does not reveal the text.
    const other = new Keyring(`1:${'c'.repeat(64)}`);
    expect(other.hasFingerprint('code 1234', fingerprint)).toBe(false);
    expect(old.hasFingerprint('x', both.fingerprint('x'))).toBe(false);
  });
});

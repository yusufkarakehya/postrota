import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export interface EncryptedValue {
  keyVersion: number;
  ciphertext: Uint8Array<ArrayBuffer>;
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * AES-256-GCM with versioned keys. New values use the highest version, older versions still
 * decrypt. `context` binds a value to its record: copied to another row, it does not decrypt.
 */
export class Keyring {
  private readonly keys = new Map<number, Buffer>();
  private readonly current: number;

  /** `spec` looks like "1:<64 hex>,2:<64 hex>". */
  constructor(spec: string) {
    for (const part of spec.split(',')) {
      const match = /^([1-9]\d{0,5}):([0-9a-f]{64})$/i.exec(part.trim());
      if (!match) throw new Error('ENCRYPTION_KEYS must look like 1:<64 hex characters>');
      this.keys.set(Number(match[1]), Buffer.from(match[2]!, 'hex'));
    }
    this.current = Math.max(...this.keys.keys());
  }

  encrypt(value: unknown, context: string): EncryptedValue {
    return this.encryptBytes(Buffer.from(JSON.stringify(value)), context);
  }

  encryptBytes(value: Uint8Array, context: string): EncryptedValue {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.keys.get(this.current)!, iv);
    cipher.setAAD(Buffer.from(context));
    const data = Buffer.concat([cipher.update(value), cipher.final()]);
    return {
      keyVersion: this.current,
      ciphertext: new Uint8Array(Buffer.concat([iv, cipher.getAuthTag(), data])),
    };
  }

  /** A value that travels through URLs: unreadable, and refused when it was changed. */
  seal(value: unknown, context: string): string {
    const { keyVersion, ciphertext } = this.encrypt(value, context);
    return `${keyVersion}.${Buffer.from(ciphertext).toString('base64url')}`;
  }

  /** Null for anything that `seal` did not make for the same context. */
  unseal(token: string, context: string): unknown {
    const [version, data] = token.split('.');
    try {
      const ciphertext = new Uint8Array(Buffer.from(data ?? '', 'base64url'));
      return this.decrypt({ keyVersion: Number(version), ciphertext }, context);
    } catch {
      return null;
    }
  }

  decrypt(value: EncryptedValue, context: string): unknown {
    return JSON.parse(this.decryptBytes(value, context).toString('utf8'));
  }

  decryptBytes({ keyVersion, ciphertext }: EncryptedValue, context: string): Buffer {
    const key = this.keys.get(keyVersion);
    if (!key) throw new Error(`Encryption key version ${keyVersion} is not configured`);
    const bytes = Buffer.from(ciphertext);
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, IV_BYTES), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const data = bytes.subarray(IV_BYTES + TAG_BYTES);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  }

  /** Recognizes the same text later without storing anything that can be guessed from. */
  fingerprint(text: string, keyVersion = this.current): string {
    const key = this.keys.get(keyVersion);
    if (!key) throw new Error(`Encryption key version ${keyVersion} is not configured`);
    const own = createHmac('sha256', key).update('fingerprint').digest();
    return `${keyVersion}:${createHmac('sha256', own).update(text).digest('hex')}`;
  }

  hasFingerprint(text: string, fingerprint: string): boolean {
    const version = Number(fingerprint.split(':')[0]);
    if (!this.keys.has(version)) return false;
    const actual = Buffer.from(this.fingerprint(text, version));
    const expected = Buffer.from(fingerprint);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }
}

import type { EncryptedValue, Keyring } from './encryption.js';

/** The part of an email that may hold passcodes, links and personal data. */
export interface EmailContent {
  html: string | null;
  text: string | null;
  headers: Record<string, string>;
}

/** Bound to the Message-ID, which is unique and known before the row exists. */
const contentContext = (messageId: string) => `email:${messageId}`;
export const attachmentContext = (messageId: string) => `email-attachment:${messageId}`;

export function sealContent(keyring: Keyring, messageId: string, content: EmailContent) {
  const { keyVersion, ciphertext } = keyring.encrypt(content, contentContext(messageId));
  return { contentKeyVersion: keyVersion, contentCiphertext: ciphertext };
}

/** Null when the content has been deleted. */
export function openContent(
  keyring: Keyring,
  email: {
    messageId: string;
    contentKeyVersion: number | null;
    contentCiphertext: EncryptedValue['ciphertext'] | null;
  },
): EmailContent | null {
  const { messageId, contentKeyVersion: keyVersion, contentCiphertext: ciphertext } = email;
  if (keyVersion === null || ciphertext === null) return null;
  return keyring.decrypt({ keyVersion, ciphertext }, contentContext(messageId)) as EmailContent;
}

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ProviderError, type ErrorCategory } from '../types.js';
import { defineProvider } from './define.js';

/** The part of the first recipient before "@" selects the outcome. Anything else is accepted. */
const OUTCOMES: Record<string, ErrorCategory> = {
  'temporary-failure': 'temporary',
  'invalid-recipient': 'invalid_recipient',
  'permanent-failure': 'permanent',
  'quota-exceeded': 'quota_exceeded',
  'unknown-outcome': 'unknown_outcome',
};

/** Never contacts anyone. Not available in production. */
export const fake = defineProvider({
  capabilities: { api: 'https', idempotent: false, attachments: true },
  config: z.strictObject({}),
  credentials: z.strictObject({}),
  create: () => ({
    send(message) {
      const outcome = OUTCOMES[message.to[0]?.split('@')[0] ?? ''];
      return outcome
        ? Promise.reject(new ProviderError(outcome, `Simulated ${outcome}`, 'fake'))
        : Promise.resolve({ providerMessageId: `fake-${randomUUID()}`, rejectedRecipients: [] });
    },
    verifyConnection: () => Promise.resolve('ok'),
  }),
});

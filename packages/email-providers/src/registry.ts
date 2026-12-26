import type { EncryptedValue, Keyring } from '@postrota/shared';
import { amazonSes } from './adapters/amazon-ses.js';
import { brevo } from './adapters/brevo.js';
import type { ProviderDefinition } from './adapters/define.js';
import { fake } from './adapters/fake.js';
import { genericSmtp } from './adapters/generic-smtp.js';
import { mailersend } from './adapters/mailersend.js';
import { mailjet } from './adapters/mailjet.js';
import { mailtrap } from './adapters/mailtrap.js';
import { oracle } from './adapters/oracle.js';
import { postal } from './adapters/postal.js';
import { resend } from './adapters/resend.js';
import { sendgrid } from './adapters/sendgrid.js';
import { smtp2go } from './adapters/smtp2go.js';
import type { EmailProvider, ProviderOptions } from './types.js';

/** To add a provider: write its adapter, add it here and to the ProviderType enum. */
export const PROVIDERS = {
  generic_smtp: genericSmtp,
  oracle,
  brevo,
  resend,
  mailjet,
  mailtrap,
  smtp2go,
  mailersend,
  amazon_ses: amazonSes,
  sendgrid,
  postal,
  fake,
} satisfies Record<string, ProviderDefinition>;

export type SupportedProviderType = keyof typeof PROVIDERS;
export const PROVIDER_TYPES = Object.keys(PROVIDERS) as SupportedProviderType[];

export function providerDefinition(type: string): ProviderDefinition {
  if (!Object.hasOwn(PROVIDERS, type)) throw new Error(`Provider type ${type} is not supported`);
  return PROVIDERS[type as SupportedProviderType];
}

export const credentialContext = (providerId: string) => `provider:${providerId}`;
export const webhookSecretContext = (providerId: string) => `provider-webhook:${providerId}`;

export interface StoredProvider {
  id: string;
  type: string;
  config: unknown;
  credential: EncryptedValue | null;
}

export type OpenProvider = (stored: StoredProvider) => EmailProvider;

export const createProviderOpener =
  (keyring: Keyring, options: ProviderOptions): OpenProvider =>
  ({ id, type, config, credential }) => {
    if (type === 'fake' && !options.allowFake) {
      throw new Error('The fake provider is not available in production');
    }
    const credentials = credential ? keyring.decrypt(credential, credentialContext(id)) : {};
    return providerDefinition(type).open(config, credentials, options);
  };

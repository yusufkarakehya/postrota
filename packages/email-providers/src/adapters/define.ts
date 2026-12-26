import { z } from 'zod';
import type {
  EmailAddress,
  EmailProvider,
  ProviderCapabilities,
  ProviderOptions,
  ProviderWebhook,
} from '../types.js';

export interface ProviderContext<Config, Credentials> {
  config: Config;
  credentials: Credentials;
  options: ProviderOptions;
}

export interface ProviderDefinition {
  capabilities: ProviderCapabilities;
  /** Settings that may be shown in the dashboard. Secrets belong in `credentials`. */
  config: z.ZodType;
  credentials: z.ZodType;
  /** How the provider reports deliveries and bounces. Missing when it cannot. */
  webhook?: ProviderWebhook;
  /** Whether these settings name a mailbox for returned emails. */
  hasMailbox(config: unknown): boolean;
  open(config: unknown, credentials: unknown, options: ProviderOptions): EmailProvider;
}

/** Ties the schemas of one provider to its adapter, so an adapter only sees validated input. */
export function defineProvider<C extends z.ZodType, S extends z.ZodType>(definition: {
  capabilities: ProviderCapabilities;
  config: C;
  credentials: S;
  webhook?: ProviderWebhook;
  hasMailbox?(config: z.output<C>): boolean;
  create(context: ProviderContext<z.output<C>, z.output<S>>): EmailProvider;
}): ProviderDefinition {
  return {
    capabilities: definition.capabilities,
    config: definition.config,
    credentials: definition.credentials,
    ...(definition.webhook && { webhook: definition.webhook }),
    hasMailbox: (config) => definition.hasMailbox?.(definition.config.parse(config)) ?? false,
    open: (config, credentials, options) =>
      definition.create({
        config: definition.config.parse(config),
        credentials: definition.credentials.parse(credentials),
        options,
      }),
  };
}

export const apiKeyCredentials = z.strictObject({
  // Printable ASCII only: the key goes into an HTTP header.
  apiKey: z.string().regex(/^[\x21-\x7e]{8,500}$/, 'Must be a valid API key'),
});

/** `Name <email>` with the name quoted, so it cannot break out of its field. */
export const formatAddress = ({ email, name }: EmailAddress): string =>
  name ? `"${name.replace(/[\\"]/g, '\\$&')}" <${email}>` : email;

/** The name under which our email id travels with an email, where a provider allows that. */
export const EMAIL_ID_FIELD = 'postrota_email_id';

export const recipientObjects = (emails: string[]) => emails.map((email) => ({ email }));

export const base64 = (content: Buffer): string => content.toString('base64');

export function textToHtml(text: string): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<div style="white-space:pre-wrap">${escaped}</div>`;
}

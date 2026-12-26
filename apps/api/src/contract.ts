/**
 * What the dashboard gets from this API, derived from the services themselves. Types only: the
 * dashboard must never import code from here.
 */
import type { Prisma } from '@postrota/database';
import type { AuthController } from './auth/auth.controller.js';
import type { DomainsService } from './domains/domains.service.js';
import type { ManageEmailsService } from './emails/manage-emails.service.js';
import type { OrganizationsService } from './organizations/organizations.service.js';
import type { ApiKeysService } from './projects/api-keys.service.js';
import type { ProjectsService } from './projects/projects.service.js';
import type { ProvidersService } from './providers/providers.service.js';
import type { RoutingRulesService } from './routing/routing-rules.js';
import type { StatsService } from './stats/stats.service.js';
import type { SuppressionsService } from './suppressions/suppressions.js';
import type { SystemController } from './system/system.controller.js';
import type { TemplatesService } from './templates/templates.service.js';
import type { WebhooksService } from './webhooks/webhooks.js';

/** The shape of a value after JSON has carried it. */
export type Json<T> = [Prisma.JsonValue] extends [T] ? unknown : JsonOf<T>;
type JsonOf<T> = T extends Date
  ? string
  : T extends readonly (infer Item)[]
    ? Json<Item>[]
    : T extends object
      ? { [Key in keyof T]: Json<T[Key]> }
      : T;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches every method
type Method = (...args: any[]) => unknown;
type Result<T extends Method> = Json<Awaited<ReturnType<T>>>;
type Item<T extends Method> = Result<T> extends { data: (infer Row)[] } ? Row : never;

export type Me = Result<AuthController['me']>;
export type AuthOptions = Result<AuthController['options']>;
export type Session = Result<AuthController['refresh']>;
export type LoginAnswer = Result<AuthController['login']>;

export type Organization = Result<OrganizationsService['get']>;
export type Member = Item<OrganizationsService['listMembers']>;
export type Invitation = Item<OrganizationsService['listInvitations']>;
export type NewInvitation = Result<OrganizationsService['invite']>;
export type AuditLog = Item<OrganizationsService['listAuditLogs']>;

export type Project = Item<ProjectsService['list']>;
export type ProjectDetail = Result<ProjectsService['get']>;
export type ApiKey = Item<ApiKeysService['list']>;
export type NewApiKey = Result<ApiKeysService['create']>;

export type Provider = Item<ProvidersService['list']>;
type TypeInfo = Awaited<ReturnType<ProvidersService['types']>>['data'][number];
/** The part of a JSON Schema that the settings of the providers use. */
export interface FormSchema {
  properties?: Record<
    string,
    {
      type?: string;
      enum?: string[];
      default?: unknown;
      format?: string;
      minimum?: number;
      maximum?: number;
    }
  >;
  required?: string[];
}
export type ProviderTypeInfo = Omit<TypeInfo, 'config' | 'credentials'> & {
  config: FormSchema;
  credentials: FormSchema;
};
export type ProviderCheck = Result<ProvidersService['verify']>;
export type ProviderTestResult = Result<ProvidersService['sendTestEmail']>;
export type RemoteQuotaResult = Result<ProvidersService['remoteQuota']>;
export type NewProviderSecret = Result<ProvidersService['setWebhookSecret']>;
export type RoutingRule = Item<RoutingRulesService['list']>;

export type Domain = Item<DomainsService['list']>;
export type DomainCheck = Result<DomainsService['check']>;
export type Sender = Item<DomainsService['listSenders']>;

export type Email = Item<ManageEmailsService['list']>;
export type EmailDetail = Result<ManageEmailsService['get']>;

export type Template = Item<TemplatesService['list']>;
export type TemplateDetail = Result<TemplatesService['get']>;
export type TemplatePreview = Result<TemplatesService['preview']>;
export type Starters = Result<TemplatesService['starters']>;

export type Suppression = Item<SuppressionsService['list']>;
export type Webhook = Item<WebhooksService['list']>;
export type NewWebhook = Result<WebhooksService['create']>;
export type WebhookDelivery = Item<WebhooksService['listDeliveries']>;

export type Overview = Result<StatsService['overview']>;
export type Stats = Result<StatsService['stats']>;
export type Queues = Result<StatsService['queues']>;
export type SystemEmail = Result<SystemController['get']>['email'];
export type { Alert } from './stats/stats.service.js';

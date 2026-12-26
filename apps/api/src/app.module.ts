import { randomUUID } from 'node:crypto';
import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { LoggerModule } from 'nestjs-pino';
import { AccessGuard } from './access/access.guard.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { LoginCodeService } from './auth/login-code.service.js';
import { ACCESS_TOKEN_SECONDS, SessionService } from './auth/session.service.js';
import { ErrorFilter } from './common/error.filter.js';
import type { Config } from './config.js';
import { DomainsController } from './domains/domains.controller.js';
import { DomainsService } from './domains/domains.service.js';
import { EmailsController } from './emails/emails.controller.js';
import { EmailsService } from './emails/emails.service.js';
import { ManageEmailsController } from './emails/manage-emails.controller.js';
import { ManageEmailsService } from './emails/manage-emails.service.js';
import { InfraModule } from './infra/infra.module.js';
import { OrganizationsController } from './organizations/organizations.controller.js';
import { OrganizationsService } from './organizations/organizations.service.js';
import { ApiKeysService } from './projects/api-keys.service.js';
import { ProjectsController } from './projects/projects.controller.js';
import { ProjectsService } from './projects/projects.service.js';
import { ProvidersController } from './providers/providers.controller.js';
import { ProvidersService } from './providers/providers.service.js';
import { RoutingRulesController, RoutingRulesService } from './routing/routing-rules.js';
import { StatsController } from './stats/stats.controller.js';
import { StatsService } from './stats/stats.service.js';
import { SuppressionsController, SuppressionsService } from './suppressions/suppressions.js';
import { UnsubscribeController } from './suppressions/unsubscribe.controller.js';
import { HealthController } from './system/health.controller.js';
import { MetricsController } from './system/metrics.controller.js';
import { PublicApiController } from './system/public-api.controller.js';
import { SystemMailService } from './system/system-mail.service.js';
import { SystemController } from './system/system.controller.js';
import {
  PublicTemplatesController,
  TemplatesController,
} from './templates/templates.controller.js';
import { TemplatesService } from './templates/templates.service.js';
import { ProviderWebhooksController } from './webhooks/provider-webhooks.controller.js';
import { WebhooksController, WebhooksService } from './webhooks/webhooks.js';

@Module({})
export class AppModule {
  static register(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [
        InfraModule.register(config),
        JwtModule.register({
          secret: config.JWT_SECRET,
          signOptions: { expiresIn: ACCESS_TOKEN_SECONDS, algorithm: 'HS256' },
          verifyOptions: { algorithms: ['HS256'] },
        }),
        LoggerModule.forRoot({
          pinoHttp: {
            level: config.LOG_LEVEL,
            genReqId: (_request, response) => {
              const id = randomUUID();
              response.setHeader('X-Request-Id', id);
              return id;
            },
            // Bodies are never logged. These cover the headers that carry credentials.
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
            ],
            autoLogging: { ignore: (request) => request.url?.startsWith('/health/') ?? false },
          },
        }),
      ],
      controllers: [
        AuthController,
        OrganizationsController,
        ProjectsController,
        ProvidersController,
        DomainsController,
        RoutingRulesController,
        EmailsController,
        ManageEmailsController,
        TemplatesController,
        PublicTemplatesController,
        SuppressionsController,
        UnsubscribeController,
        WebhooksController,
        ProviderWebhooksController,
        StatsController,
        SystemController,
        MetricsController,
        PublicApiController,
        HealthController,
      ],
      providers: [
        AuthService,
        SessionService,
        LoginCodeService,
        OrganizationsService,
        ProjectsService,
        ApiKeysService,
        ProvidersService,
        DomainsService,
        RoutingRulesService,
        EmailsService,
        ManageEmailsService,
        TemplatesService,
        SuppressionsService,
        WebhooksService,
        StatsService,
        SystemMailService,
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_FILTER, useClass: ErrorFilter },
      ],
    };
  }
}

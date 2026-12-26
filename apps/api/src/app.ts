import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { json, text, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { validationPipe } from './common/validation.js';
import type { Config } from './config.js';
import { measureRequests } from './system/metrics.controller.js';

export async function createApp(config: Config): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(config), {
    bufferLogs: true,
    abortOnError: false,
  });
  app.useLogger(app.get(Logger));
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.use(measureRequests);
  // Signatures cover the exact text, so these bodies are not parsed.
  app.use('/webhooks/providers', text({ type: () => true, limit: '2mb' }));
  // Room for 10 MB of attachments, which base64 makes a third larger.
  const large = json({ limit: '15mb' });
  app.use('/v1/emails', (request: Request, response: Response, next: NextFunction) => {
    const hasKey = /^Bearer prt_/.test(request.headers.authorization ?? '');
    if (hasKey) large(request, response, next);
    else next();
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({ origin: config.CORS_ORIGINS, credentials: true });
  app.useGlobalPipes(validationPipe());
  app.enableShutdownHooks();

  if (config.SWAGGER_ENABLED) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Postrota API')
        .setVersion('0.1.0')
        .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'user')
        .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'apiKey')
        .build(),
    );
    SwaggerModule.setup('docs', app, document);
  }
  return app;
}

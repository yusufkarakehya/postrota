import { Controller, Get, Headers, Inject, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { AppError, hashToken, notFound, tokenMatchesHash } from '@postrota/shared';
import { parentFrom, SpanKind, startSpan, type Span } from '@postrota/shared/tracing';
import type { NextFunction, Request, Response } from 'express';
import { collectDefaultMetrics, Histogram, Registry } from 'prom-client';
import { Public } from '../access/access.js';
import { CONFIG, type Config } from '../config.js';

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

const duration = new Histogram({
  name: 'postrota_http_request_duration_seconds',
  help: 'Duration of HTTP requests',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

/** Labels use the route pattern, never the path: ids would create endless time series. */
export function measureRequests(request: Request, response: Response, next: NextFunction) {
  const stop = duration.startTimer();
  const { method } = request;
  const span = startSpan(
    method,
    SpanKind.SERVER,
    { 'http.request.method': method },
    parentFrom(request.header('traceparent')),
  );
  (response.locals as { span?: Span }).span = span;
  response.once('close', () => {
    const { path } = (request.route ?? {}) as { path?: unknown };
    const route = typeof path === 'string' ? path : 'unmatched';
    const status = response.statusCode;
    stop({ method, route, status });
    span.updateName(`${method} ${route}`);
    span.setAttributes({ 'http.route': route, 'http.response.status_code': status });
    span.end();
  });
  next();
}

@ApiExcludeController()
@Controller('metrics')
export class MetricsController {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  /** Off until METRICS_TOKEN is set. */
  @Public()
  @Get()
  async read(
    @Headers('authorization') authorization: string | undefined,
    @Res() response: Response,
  ) {
    const expected = this.config.METRICS_TOKEN;
    if (!expected) throw notFound('Metrics');
    const token = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    if (!token || !tokenMatchesHash(token, hashToken(expected))) {
      throw new AppError('unauthenticated', 'Metrics need their token');
    }
    response.type(registry.contentType).send(await registry.metrics());
  }
}

import {
  isSpanContextValid,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Context,
  type Span,
} from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider, type SpanProcessor } from '@opentelemetry/sdk-trace';

export { SpanKind, type Span };

/**
 * Sends traces to the collector in OTEL_EXPORTER_OTLP_ENDPOINT, which error trackers can read
 * too. Without that variable spans cost nothing and go nowhere. Returns how to flush and stop.
 */
export function startTracing(
  serviceName: string,
  processor: SpanProcessor | null = process.env.OTEL_EXPORTER_OTLP_ENDPOINT
    ? new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })
    : null,
): () => Promise<void> {
  if (!processor) return () => Promise.resolve();
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      'service.name': process.env.OTEL_SERVICE_NAME ?? serviceName,
    }),
    spanProcessors: [processor],
  });
  trace.setGlobalTracerProvider(provider);
  // A collector that is down must not keep the process from stopping.
  return () => provider.shutdown().catch(() => undefined);
}

type Attributes = Record<string, string | number>;

export const startSpan = (
  name: string,
  kind: SpanKind,
  attributes: Attributes,
  parent: Context = ROOT_CONTEXT,
): Span => trace.getTracer('postrota').startSpan(name, { kind, attributes }, parent);

/** Continues the trace of the caller. See https://www.w3.org/TR/trace-context/#traceparent-header */
export function parentFrom(traceparent: string | undefined): Context {
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(traceparent ?? '');
  if (!match) return ROOT_CONTEXT;
  const [, traceId, spanId, flags] = match as unknown as [string, string, string, string];
  const context = { traceId, spanId, traceFlags: parseInt(flags, 16) & 1, isRemote: true };
  return isSpanContextValid(context) ? trace.setSpanContext(ROOT_CONTEXT, context) : ROOT_CONTEXT;
}

export function failSpan(span: Span, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error) span.recordException(error);
  span.setStatus({ code: SpanStatusCode.ERROR, message });
}

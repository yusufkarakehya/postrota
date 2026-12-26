import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { expect, it } from 'vitest';
import { failSpan, parentFrom, SpanKind, startSpan, startTracing } from './tracing.js';

it('continues the trace of the caller and records failures', () => {
  // Before tracing is started this must be harmless.
  startSpan('ignored', SpanKind.SERVER, {}).end();
  const exporter = new InMemorySpanExporter();
  startTracing('test', new SimpleSpanProcessor({ exporter }));

  const traceId = 'a'.repeat(32);
  const span = startSpan(
    'GET /x',
    SpanKind.SERVER,
    { n: 1 },
    parentFrom(`00-${traceId}-${'b'.repeat(16)}-01`),
  );
  failSpan(span, new Error('broken'));
  span.end();
  startSpan('own', SpanKind.SERVER, {}, parentFrom('nonsense')).end();

  const [first, second] = exporter.getFinishedSpans();
  expect(first!.spanContext().traceId).toBe(traceId);
  expect(first!.status.message).toBe('broken');
  expect(first!.events[0]!.name).toBe('exception');
  expect(second!.spanContext().traceId).not.toBe(traceId);
  expect(second!.resource.attributes['service.name']).toBe('test');
});

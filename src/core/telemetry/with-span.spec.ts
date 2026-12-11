import { SpanStatusCode } from '@opentelemetry/api';
import { startInMemoryTelemetry } from '../../../test/helpers/in-memory-telemetry';
import { withSpan } from './with-span';

describe('withSpan', () => {
  const telemetry = startInMemoryTelemetry();

  beforeEach(() => telemetry.clearSpans());
  afterAll(() => telemetry.stop());

  it('returns the result and ends the span with its attributes', async () => {
    const result = await withSpan('step.ok', () => 42, { 'amp.eval.type': 'url' });

    const [span] = telemetry.spans();
    expect(result).toBe(42);
    expect(span.name).toBe('step.ok');
    expect(span.attributes).toEqual({ 'amp.eval.type': 'url' });
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
    expect(span.ended).toBe(true);
  });

  it('records the failure, ends the span and throws again', async () => {
    const failure = new Error('boom');

    await expect(withSpan('step.fail', () => Promise.reject(failure))).rejects.toBe(failure);

    const [span] = telemetry.spans();
    expect(span.status).toEqual({ code: SpanStatusCode.ERROR, message: 'boom' });
    expect(span.events.map((event) => event.name)).toEqual(['exception']);
    expect(span.ended).toBe(true);
  });

  it('records the failure of work that throws before returning a promise', async () => {
    await expect(
      withSpan('step.sync', () => {
        throw new Error('sync');
      }),
    ).rejects.toThrow('sync');

    expect(telemetry.spans()[0].status.code).toBe(SpanStatusCode.ERROR);
  });

  it('makes a span opened inside another its child', async () => {
    await withSpan('outer', () => withSpan('inner', () => undefined));

    const spans = telemetry.spans();
    const outer = spans.find((span) => span.name === 'outer')!;
    const inner = spans.find((span) => span.name === 'inner')!;
    expect(inner.parentSpanContext?.spanId).toBe(outer.spanContext().spanId);
    expect(outer.parentSpanContext).toBeUndefined();
  });

  it('measures every step with its name and outcome', async () => {
    await withSpan('step.measured', () => undefined);
    await withSpan('step.measured', () => Promise.reject(new Error('x'))).catch(() => undefined);

    const metrics = await telemetry.collectMetrics();
    const histogram = metrics.find((metric) => metric.descriptor.name === 'amp.step.duration')!;
    const outcomes = histogram.dataPoints
      .filter((point) => point.attributes.step === 'step.measured')
      .map((point) => ({
        outcome: point.attributes.outcome,
        count: (point.value as { count: number }).count,
      }));
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { outcome: 'success', count: 1 },
        { outcome: 'failure', count: 1 },
      ]),
    );
  });
});

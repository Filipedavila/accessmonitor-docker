import { SpanStatusCode } from '@opentelemetry/api';
import { startInMemoryTelemetry } from '../../../test/helpers/in-memory-telemetry';
import { withSpan } from '../../core/telemetry/with-span';
import { EvaluationTrace } from './evaluation-telemetry';

const PAGE = 'https://user:secret@www.exemplo.pt/a/pagina?token=abc#parte';

describe('EvaluationTrace', () => {
  const telemetry = startInMemoryTelemetry();

  beforeEach(() => telemetry.clearSpans());
  afterAll(() => telemetry.stop());

  const spanNamed = (name: string) => telemetry.spans().find((span) => span.name === name)!;

  describe('traces', () => {
    it('describes the page by host and path, never by query or credentials', () => {
      const trace = new EvaluationTrace(
        { type: 'url', payload: PAGE },
        { clientIp: '203.0.113.7' },
      );
      trace.end('completed');

      const { attributes } = spanNamed('amp.evaluation');
      expect(attributes).toMatchObject({
        'amp.eval.type': 'url',
        'url.host': 'www.exemplo.pt',
        'url.path': '/a/pagina',
        'client.address': '203.0.113.7',
      });
      expect(JSON.stringify(attributes)).not.toMatch(/secret|token=abc|url\.full/);
    });

    it('does not describe a page for pasted html', () => {
      new EvaluationTrace({ type: 'html', payload: '<p>x</p>' }).end('completed');

      expect(Object.keys(spanNamed('amp.evaluation').attributes)).toEqual([
        'amp.eval.type',
        ...['amp.total.duration_ms', 'amp.eval.outcome'],
      ]);
    });

    it('records the queue wait and the run as children of the request', () => {
      const trace = new EvaluationTrace({ type: 'url', payload: PAGE });
      trace.started();
      trace.end('completed');

      const root = spanNamed('amp.evaluation').spanContext().spanId;
      expect(spanNamed('amp.queue.wait').parentSpanContext?.spanId).toBe(root);
      expect(spanNamed('amp.evaluation.run').parentSpanContext?.spanId).toBe(root);
    });

    it('ends the queue span of a request that never left the queue', () => {
      new EvaluationTrace({ type: 'url', payload: PAGE }).end('aborted');

      expect(spanNamed('amp.queue.wait').ended).toBe(true);
      expect(telemetry.spans().some((span) => span.name === 'amp.evaluation.run')).toBe(false);
    });

    it('runs the steps of the task inside the evaluation span', async () => {
      const trace = new EvaluationTrace({ type: 'url', payload: PAGE });
      trace.started();
      await trace.inRun(() => withSpan('qualweb.evaluate', () => undefined));
      trace.end('completed');

      expect(spanNamed('qualweb.evaluate').parentSpanContext?.spanId).toBe(
        spanNamed('amp.evaluation.run').spanContext().spanId,
      );
    });

    it('marks a failed request with the error', () => {
      const trace = new EvaluationTrace({ type: 'url', payload: PAGE });
      trace.started();
      trace.end('failed', new Error('timeout'));

      expect(spanNamed('amp.evaluation').status).toEqual({
        code: SpanStatusCode.ERROR,
        message: 'timeout',
      });
      expect(spanNamed('amp.evaluation').events.map((event) => event.name)).toEqual(['exception']);
      expect(spanNamed('amp.evaluation.run').status.code).toBe(SpanStatusCode.ERROR);
    });

    it('ends only once', () => {
      const trace = new EvaluationTrace({ type: 'url', payload: PAGE });

      expect(trace.end('completed')).toBeDefined();
      expect(trace.end('aborted')).toBeUndefined();
      expect(telemetry.spans().filter((span) => span.name === 'amp.evaluation')).toHaveLength(1);
    });
  });

  describe('summary', () => {
    it('has what is needed to count pages and follow abuse', () => {
      const trace = new EvaluationTrace(
        { type: 'url', payload: PAGE },
        { clientIp: '203.0.113.7' },
      );
      trace.started();

      expect(trace.end('completed')).toEqual({
        'amp.eval.type': 'url',
        'amp.eval.outcome': 'completed',
        'url.host': 'www.exemplo.pt',
        'url.path': '/a/pagina',
        'client.address': '203.0.113.7',
        'amp.total.duration_ms': expect.any(Number),
        'amp.queue.wait_ms': expect.any(Number),
      });
    });

    it('marks an invalid url instead of throwing', () => {
      const summary = new EvaluationTrace({ type: 'url', payload: 'não é um url' }).end('failed');

      expect(summary).toMatchObject({ 'url.host': 'invalid', 'url.path': '' });
    });
  });

  describe('metrics', () => {
    const named = (all: Awaited<ReturnType<typeof telemetry.collectMetrics>>, name: string) =>
      all.find((metric) => metric.descriptor.name === name)!;

    it('counts evaluations by type and outcome only', async () => {
      await telemetry.collectMetrics();
      new EvaluationTrace({ type: 'url', payload: PAGE }, { clientIp: '203.0.113.7' }).end(
        'completed',
      );
      new EvaluationTrace({ type: 'url', payload: 'https://outro.pt/x' }).end('completed');

      const counter = named(await telemetry.collectMetrics(), 'amp.evaluations');
      expect(counter.dataPoints).toHaveLength(1);
      expect(counter.dataPoints[0].attributes).toEqual({
        'amp.eval.type': 'url',
        'amp.eval.outcome': 'completed',
      });
      expect(counter.dataPoints[0].value).toBe(2);
    });

    it('measures the total, the queue wait and the run', async () => {
      await telemetry.collectMetrics();
      const trace = new EvaluationTrace({ type: 'html', payload: '<p>x</p>' });
      trace.started();
      trace.end('completed');

      const all = await telemetry.collectMetrics();
      for (const name of [
        'amp.evaluation.total.duration',
        'amp.evaluation.queue.wait',
        'amp.evaluation.run.duration',
      ]) {
        expect(named(all, name).dataPoints[0].attributes).not.toHaveProperty('url.host');
      }
    });
  });
});

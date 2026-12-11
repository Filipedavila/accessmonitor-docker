import { Attributes, Histogram, Span, SpanStatusCode, metrics, trace } from '@opentelemetry/api';

const TRACER_NAME = 'accessmonitor.evaluation';

export type StepOutcome = 'success' | 'failure';

// Lazy, so it binds to the meter provider once the SDK has started.
let stepDuration: Histogram | undefined;
const getStepDuration = (): Histogram =>
  (stepDuration ??= metrics.getMeter(TRACER_NAME).createHistogram('amp.step.duration', {
    description: 'Time of each step of an evaluation',
    unit: 'ms',
  }));

function recordFailure(span: Span, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  span.recordException(err);
  span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
}

/** Runs `work` in a child span. Failures are recorded and rethrown; the span always ends. */
export function withSpan<T>(
  name: string,
  work: (span: Span) => T | Promise<T>,
  attributes: Attributes = {},
): Promise<T> {
  return trace.getTracer(TRACER_NAME).startActiveSpan(name, { attributes }, async (span) => {
    const startedAt = performance.now();
    let outcome: StepOutcome = 'failure';
    try {
      const result = await work(span);
      outcome = 'success';
      return result;
    } catch (error) {
      recordFailure(span, error);
      throw error;
    } finally {
      getStepDuration().record(performance.now() - startedAt, { step: name, outcome });
      span.end();
    }
  });
}

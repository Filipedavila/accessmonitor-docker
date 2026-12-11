import {
  Histogram,
  Counter,
  Span,
  SpanStatusCode,
  context,
  metrics,
  trace,
} from '@opentelemetry/api';
import type { EvaluatePublicPageInput } from './evaluation-public.service';

/**
 * Evaluation telemetry through the global OpenTelemetry API (no-op without an SDK).
 * Metrics only use type and outcome: a label per website is unbounded.
 */
const INSTRUMENTATION_NAME = 'accessmonitor.evaluation';
const tracer = trace.getTracer(INSTRUMENTATION_NAME);

interface Instruments {
  evaluations: Counter;
  totalDuration: Histogram;
  queueWait: Histogram;
  runDuration: Histogram;
}

// Lazy, so it binds to the meter provider once the SDK has started.
let instruments: Instruments | undefined;
function getInstruments(): Instruments {
  if (instruments) return instruments;
  const meter = metrics.getMeter(INSTRUMENTATION_NAME);
  instruments = {
    evaluations: meter.createCounter('amp.evaluations', {
      description: 'Requested evaluations, by type and outcome',
    }),
    totalDuration: meter.createHistogram('amp.evaluation.total.duration', {
      description: 'Time from request to result (queue + evaluation)',
      unit: 'ms',
    }),
    queueWait: meter.createHistogram('amp.evaluation.queue.wait', {
      description: 'Time waiting in the queue until a slot is available',
      unit: 'ms',
    }),
    runDuration: meter.createHistogram('amp.evaluation.run.duration', {
      description: 'Time spent evaluating (once a slot is acquired)',
      unit: 'ms',
    }),
  };
  return instruments;
}

export type EvaluationOutcome = 'completed' | 'failed' | 'aborted';

export interface EvaluationRequestContext {
  clientIp?: string;
}

/** One log line per finished evaluation. */
export interface EvaluationSummary {
  'amp.eval.type': string;
  'amp.eval.outcome': EvaluationOutcome;
  'amp.total.duration_ms': number;
  'amp.queue.wait_ms': number;
  'url.host'?: string;
  'url.path'?: string;
  'client.address'?: string;
}

const INVALID_HOST = 'invalid';

/** Host and path only: the query string may hold secrets. */
function describeUrl(url: string): { 'url.host': string; 'url.path': string } {
  try {
    const { hostname, pathname } = new URL(url);
    return { 'url.host': hostname, 'url.path': pathname };
  } catch {
    return { 'url.host': INVALID_HOST, 'url.path': '' };
  }
}

/** Follows one request through the queue and the evaluation. */
export class EvaluationTrace {
  private readonly span: Span;
  private readonly queueSpan: Span;
  private readonly metricAttrs: { 'amp.eval.type': string };
  private readonly identity: Pick<EvaluationSummary, 'url.host' | 'url.path' | 'client.address'>;
  private readonly startedAt = performance.now();
  private queueWaitMs = 0;
  private runStartedAt?: number;
  private runSpan?: Span;
  private done = false;

  constructor(input: EvaluatePublicPageInput, request: EvaluationRequestContext = {}) {
    this.metricAttrs = { 'amp.eval.type': input.type };
    this.identity = {
      ...(input.type === 'url' ? describeUrl(input.payload) : {}),
      ...(request.clientIp ? { 'client.address': request.clientIp } : {}),
    };
    this.span = tracer.startSpan('amp.evaluation', {
      attributes: { ...this.metricAttrs, ...this.identity },
    });
    this.queueSpan = tracer.startSpan(
      'amp.queue.wait',
      {},
      trace.setSpan(context.active(), this.span),
    );
  }

  /** Ends the queue wait and starts the run span. */
  started(): void {
    this.runStartedAt = performance.now();
    this.queueWaitMs = this.runStartedAt - this.startedAt;
    getInstruments().queueWait.record(this.queueWaitMs, this.metricAttrs);
    this.span.setAttribute('amp.queue.wait_ms', Math.round(this.queueWaitMs));
    this.queueSpan.end();
    this.runSpan = tracer.startSpan(
      'amp.evaluation.run',
      {},
      // Explicit parent: the queue callback loses the async context.
      trace.setSpan(context.active(), this.span),
    );
  }

  /** Runs `work` under the run span; the queue calls the task outside the request context. */
  inRun<T>(work: () => T): T {
    return context.with(trace.setSpan(context.active(), this.runSpan ?? this.span), work);
  }

  /** Ends the request. Returns the summary, or nothing if already ended. */
  end(outcome: EvaluationOutcome, error?: unknown): EvaluationSummary | undefined {
    if (this.done) return undefined;
    this.done = true;
    const now = performance.now();
    const total = now - this.startedAt;
    const { evaluations, totalDuration, runDuration } = getInstruments();

    const attrs = { ...this.metricAttrs, 'amp.eval.outcome': outcome };
    if (this.runSpan && this.runStartedAt !== undefined) {
      const run = now - this.runStartedAt;
      runDuration.record(run, attrs);
      this.span.setAttribute('amp.run.duration_ms', Math.round(run));
      if (outcome === 'failed') this.runSpan.setStatus({ code: SpanStatusCode.ERROR });
      this.runSpan.end();
    } else {
      // Never left the queue.
      this.queueSpan.end();
    }

    totalDuration.record(total, attrs);
    evaluations.add(1, attrs);

    this.span.setAttributes({
      'amp.total.duration_ms': Math.round(total),
      'amp.eval.outcome': outcome,
    });
    if (outcome === 'failed') {
      this.span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : undefined,
      });
      if (error instanceof Error) this.span.recordException(error);
    }
    this.span.end();

    return {
      ...this.metricAttrs,
      ...this.identity,
      'amp.eval.outcome': outcome,
      'amp.total.duration_ms': Math.round(total),
      'amp.queue.wait_ms': Math.round(this.queueWaitMs),
    };
  }
}

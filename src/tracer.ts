import { config as loadEnv } from 'dotenv';
import type { IncomingMessage } from 'node:http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { ENV_FILE_PATH } from './core/config-app/env-file';
import {
  DEFAULT_METRIC_EXPORT_INTERVAL_MS,
  DEFAULT_OTLP_ENDPOINT,
  DEFAULT_SERVICE_NAME,
} from './core/telemetry/defaults';
import { registerTelemetryShutdown } from './core/telemetry/shutdown';

// Exporters read OTEL_* when built, before Nest loads the env file.
loadEnv({ path: ENV_FILE_PATH, override: true, quiet: true });
process.env.OTEL_EXPORTER_OTLP_ENDPOINT ||= DEFAULT_OTLP_ENDPOINT;

const IGNORED_PATHS = ['/health', '/ready', '/metrics'];

const otelSDK = new NodeSDK({
  resource: resourceFromAttributes({
    [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || DEFAULT_SERVICE_NAME,
    [ATTR_SERVICE_VERSION]: process.env.npm_package_version || '1.0.0',
    'deployment.environment.name': process.env.NODE_ENV || 'development',
    'service.instance.id': process.env.HOSTNAME || process.pid.toString(),
  }),

  // No url: exporters use OTEL_EXPORTER_OTLP_ENDPOINT + /v1/<signal>.
  traceExporter: new OTLPTraceExporter(),

  metricReader: new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter(),
    exportIntervalMillis:
      Number(process.env.OTEL_METRIC_EXPORT_INTERVAL) || DEFAULT_METRIC_EXPORT_INTERVAL_MS,
  }),

  logRecordProcessors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],

  instrumentations: [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-fs': { enabled: false },
      '@opentelemetry/instrumentation-dns': { enabled: false },
      '@opentelemetry/instrumentation-runtime-node': { enabled: false },
      '@opentelemetry/instrumentation-router': { enabled: false },
      '@opentelemetry/instrumentation-net': { enabled: false },
      // Ships winston logs from any logger, with trace ids.
      '@opentelemetry/instrumentation-winston': { enabled: true, disableLogSending: false },
      '@opentelemetry/instrumentation-http': {
        ignoreIncomingRequestHook: (req: IncomingMessage) =>
          IGNORED_PATHS.some((path) => (req.url ?? '').includes(path)),
      },
    }),
  ],
});

otelSDK.start();
registerTelemetryShutdown(() => otelSDK.shutdown());

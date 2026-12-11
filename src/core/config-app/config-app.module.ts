import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import Joi from 'joi';
import { ENV_FILE_PATH } from './env-file';

const TRUST_PROXY_PATTERN = /^(true|[A-Za-z0-9.:/]+(\s*,\s*[A-Za-z0-9.:/]+)*)$/;
import {
  DEFAULT_METRIC_EXPORT_INTERVAL_MS,
  DEFAULT_OTLP_ENDPOINT,
  DEFAULT_SERVICE_NAME,
} from '../telemetry/defaults';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ENV_FILE_PATH,
      validationSchema: Joi.object({
        NODE_ENV: Joi.string().valid('development', 'production', 'staging', 'test').required(),
        IP_BLACKLIST_RANGES: Joi.string().allow('').default(''),
        REFERER: Joi.string().required(),
        RATE_LIMIT_ENABLED: Joi.boolean().default(true),
        RATE_LIMIT_TTL: Joi.number().integer().min(1000).default(60000),
        RATE_LIMIT_LIMIT: Joi.number().integer().min(1).default(1000),
        QUALWEB_MAX_CONCURRENCY: Joi.number().integer().min(1).default(3),
        // Remote Chrome WebSocket (e.g. ws://accessmonitor-browserless:3000). Empty = launch Chromium locally.
        QUALWEB_CHROME_URL: Joi.string()
          .uri({ scheme: ['ws', 'wss', 'http', 'https'] })
          .allow('')
          .default(''),
        // Proxy hops, 'true' or a list of IPs/CIDRs. Empty = off.
        TRUST_PROXY: Joi.string()
          .allow('')
          .invalid('false')
          .pattern(TRUST_PROXY_PATTERN)
          .default(''),
        // Read by tracer.ts before Nest starts; validated here.
        OTEL_EXPORTER_OTLP_ENDPOINT: Joi.string()
          .uri({ scheme: ['http', 'https'] })
          .default(DEFAULT_OTLP_ENDPOINT),
        OTEL_METRIC_EXPORT_INTERVAL: Joi.number()
          .integer()
          .min(1000)
          .default(DEFAULT_METRIC_EXPORT_INTERVAL_MS),
        OTEL_SERVICE_NAME: Joi.string().default(DEFAULT_SERVICE_NAME),
      }),
    }),
  ],
  exports: [ConfigModule],
})
export class ConfigAppModule {}

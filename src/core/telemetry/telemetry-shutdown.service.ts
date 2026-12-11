import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { shutdownTelemetry } from './shutdown';

/** Flushes telemetry once Nest has shut down, so spans of requests in flight are kept. */
@Injectable()
export class TelemetryShutdown implements OnApplicationShutdown {
  private readonly logger = new Logger(TelemetryShutdown.name);

  async onApplicationShutdown(): Promise<void> {
    try {
      await shutdownTelemetry();
    } catch (error) {
      this.logger.warn(
        `Telemetry shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

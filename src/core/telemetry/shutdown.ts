type Shutdown = () => Promise<void>;

let shutdown: Shutdown | undefined;

/** Set by the tracer, so importing this file never starts the SDK. */
export function registerTelemetryShutdown(handler: Shutdown): void {
  shutdown = handler;
}

/** Flushes pending telemetry. No-op if the SDK did not start. */
export async function shutdownTelemetry(): Promise<void> {
  await shutdown?.();
}

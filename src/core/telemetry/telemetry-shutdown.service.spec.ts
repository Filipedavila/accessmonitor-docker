import { registerTelemetryShutdown } from './shutdown';
import { TelemetryShutdown } from './telemetry-shutdown.service';

describe('TelemetryShutdown', () => {
  afterEach(() => registerTelemetryShutdown(async () => undefined));

  it('flushes the SDK when the application shuts down', async () => {
    const flush = jest.fn().mockResolvedValue(undefined);
    registerTelemetryShutdown(flush);

    await new TelemetryShutdown().onApplicationShutdown();

    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('does not block the shutdown when the flush fails', async () => {
    registerTelemetryShutdown(() => Promise.reject(new Error('collector down')));

    await expect(new TelemetryShutdown().onApplicationShutdown()).resolves.toBeUndefined();
  });
});

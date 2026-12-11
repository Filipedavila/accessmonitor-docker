import { startInMemoryTelemetry } from '../../../test/helpers/in-memory-telemetry';
import type { EvaluationEngine } from './contracts/evaluation-engine.contract';
import { EvaluationParserService } from './evaluation-parser.service';
import { EvaluationPublicService } from './evaluation-public.service';

describe('EvaluationPublicService', () => {
  const telemetry = startInMemoryTelemetry();
  const report = { metadata: {}, snapshot: {}, telemetry: {}, scoring: {} };

  beforeEach(() => telemetry.clearSpans());
  afterAll(() => telemetry.stop());

  const serviceWith = (parse: jest.Mock) =>
    new EvaluationPublicService(
      { evaluate: jest.fn().mockResolvedValue({}) } as unknown as EvaluationEngine,
      { parseEvaluation: parse } as unknown as EvaluationParserService,
    );

  it('times the parsing of the raw report in its own span', async () => {
    const service = serviceWith(jest.fn().mockReturnValue({ evaluationReport: report }));

    await expect(
      service.evaluateAuditReport({ type: 'url', payload: 'https://a.pt' }),
    ).resolves.toBe(report);

    expect(telemetry.spans().map((span) => span.name)).toEqual(['amp.parse']);
  });

  it('marks the parsing span as failed when the report cannot be parsed', async () => {
    const service = serviceWith(
      jest.fn().mockImplementation(() => {
        throw new Error('bad report');
      }),
    );

    await expect(
      service.evaluateAuditReport({ type: 'url', payload: 'https://a.pt' }),
    ).rejects.toThrow('bad report');

    expect(telemetry.spans()[0].status.message).toBe('bad report');
  });
});

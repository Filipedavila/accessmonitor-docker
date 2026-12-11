import { QualWeb, QualwebOptions, PuppeteerFingerprintDriver } from '@qualweb/core';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ACTRules } from '@qualweb/act-rules';
import { WCAGTechniques } from '@qualweb/wcag-techniques';
import { BestPractices } from '@qualweb/best-practices';
import { Counter } from '@qualweb/counter';
import { z } from 'zod';
import {
  EvaluateOptions,
  EvaluationEngine,
  EvaluationType,
} from '../contracts/evaluation-engine.contract';
import { createLogger } from 'winston';
import { EvaluationAbortedError, EvaluationTimeoutError } from '../evaluation.errors';
import { withSpan } from '../../../core/telemetry/with-span';

const QUALWEB_START_TIMEOUT = 30_000;
export const EVALUATION_TIMEOUT_MS = 35_000;

const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const LANGUAGE = 'pt-pt,pt';

const BROWSER_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--disable-accelerated-2d-canvas',
  '--no-first-run',
  '--disable-blink-features=AutomationControlled',
  '--disable-extensions',
  '--no-zygote',
  '--js-flags=--max-old-space-size=512',
  `--user-agent=${USER_AGENT}`,
  `--lang=${LANGUAGE}`,
];

const UrlSchema = z
  .string()
  .url()
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        const host = parsed.hostname.toLowerCase();
        return !['localhost', '127.0.0.1', '169.254.169.254', '0.0.0.0'].includes(host);
      } catch {
        return false;
      }
    },
    { message: 'URL resolves to a restricted or invalid address (SSRF protection).' },
  );

type QualwebReports = Awaited<ReturnType<QualWeb['evaluate']>>;
type QualwebReport = QualwebReports[string];

const normalizeUrl = (s: string) => s.replace(/\/$/, '');

@Injectable()
export class QualWebPuppeteerEngine implements EvaluationEngine {
  private readonly logger = createLogger({ defaultMeta: { service: QualWebPuppeteerEngine.name } });
  private readonly driver: PuppeteerFingerprintDriver;

  constructor(private readonly configService: ConfigService) {
    // QUALWEB_CHROME_URL (ws://host:port): remote browser such as browserless.
    // If empty, QualWeb launches a local Chromium.
    const browserEndpoint = this.configService.get<string>('QUALWEB_CHROME_URL');
    this.driver = new PuppeteerFingerprintDriver({
      launchOptions: { headless: true, args: ['--disable-blink-features=AutomationControlled'] },
      ...(browserEndpoint ? { browserEndpoint } : {}),
    });
  }

  private createModules(): QualwebOptions['modules'] {
    return [
      new ACTRules({ exclude: [] }),
      new WCAGTechniques(),
      new BestPractices(),
      new Counter(),
    ];
  }

  private createEvaluationOptions(payload: string, type: EvaluationType): QualwebOptions {
    return {
      modules: this.createModules(),
      waitUntil: ['load', 'networkidle2'],
      log: { file: false },
      ...(type === 'url' ? { url: payload } : { html: payload }),
    };
  }

  /** Só valida (SSRF/formato) quando é URL; para HTML devolve o payload tal como está. */
  private resolveTarget(payload: string, type: EvaluationType): string {
    if (type !== 'url') {
      if (!payload || !payload.trim()) {
        throw new Error('Invalid evaluation parameter: HTML payload is empty.');
      }
      return payload;
    }

    const parseResult = UrlSchema.safeParse(payload);
    if (!parseResult.success) {
      throw new Error(
        `Invalid evaluation parameter: URL must be a valid format. Details: ${parseResult.error.message}`,
      );
    }
    return parseResult.data;
  }

  private validateReports(reports: QualwebReports | null | undefined, label: string): void {
    if (!reports || typeof reports !== 'object') {
      throw new Error('Invalid report: QualWeb returned null or invalid data.');
    }

    if (Object.keys(reports).length === 0) {
      throw new Error(`Invalid resource: QualWeb returned an empty report for ${label}`);
    }
  }

  private pickReport(reports: QualwebReports, target: string, type: EvaluationType): QualwebReport {
    const keys = Object.keys(reports);

    if (type === 'url') {
      const key = keys.find((k) => normalizeUrl(k) === normalizeUrl(target)) ?? keys[0];
      return reports[key];
    }

    // HTML: a chave não é o payload (no QualWeb costuma ser 'customHtml'); fallback para a primeira
    return reports['customHtml'] ?? reports[keys[0]];
  }

  public async evaluate(
    payload: string,
    type: EvaluationType,
    options: EvaluateOptions = {},
  ): Promise<QualwebReport> {
    const { signal, timeoutMs = EVALUATION_TIMEOUT_MS } = options;
    const target = this.resolveTarget(payload, type);
    // Evita escrever o HTML inteiro em logs/erros
    const label = type === 'url' ? `URL ${target}` : '[HTML Payload]';

    if (signal?.aborted) throw new EvaluationAbortedError();

    const qualweb = new QualWeb(undefined, this.driver);
    let stopped: Promise<void> | undefined;
    // Idempotente: fecha o browser (e portanto todas as páginas) uma única vez.
    const stopBrowser = (): Promise<void> => {
      stopped ??= qualweb.stop().catch((cleanupError) => {
        const cleanupMsg =
          cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
        this.logger.warn(`Failed to cleanly stop QualWeb for ${label}: ${cleanupMsg}`);
      });
      return stopped;
    };

    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;

    // Rejeita no timeout ou abort, e fecha o Chromium de imediato para libertar o slot.
    const interruption = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        void stopBrowser();
        reject(new EvaluationTimeoutError(timeoutMs));
      }, timeoutMs);
      onAbort = () => {
        void stopBrowser();
        reject(new EvaluationAbortedError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    interruption.catch(() => undefined); // evita unhandledRejection se a avaliação terminar antes

    const run = async () => {
      await withSpan('qualweb.start', () =>
        qualweb.start(
          {
            // Single session: the default pool ignores the remote browser endpoint.
            mode: 'single',
            timeout: QUALWEB_START_TIMEOUT,
          },
          {
            headless: true,
            args: BROWSER_ARGS,
          },
        ),
      );

      const reports = await withSpan(
        'qualweb.evaluate',
        () => qualweb.evaluate(this.createEvaluationOptions(target, type)),
        { 'amp.eval.type': type },
      );
      this.validateReports(reports, label);

      const evaluationReport = this.pickReport(reports, target, type);
      if (!evaluationReport) {
        throw new Error(`QualWeb evaluation output missing report payload for ${label}`);
      }
      return evaluationReport;
    };

    const running = run();
    running.catch(() => undefined); // erros tardios após timeout/abort são esperados

    try {
      return await Promise.race([running, interruption]);
    } catch (error) {
      if (error instanceof EvaluationTimeoutError || error instanceof EvaluationAbortedError) {
        throw error;
      }
      const errorMsg = error instanceof Error ? error.message : String(error);
      this.logger.error(`QualWeb evaluation failed for ${label}: ${errorMsg}`);
      throw new Error(`QualWeb evaluation failed: ${errorMsg}`, { cause: error });
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      await withSpan('qualweb.stop', () => stopBrowser());
    }
  }
}

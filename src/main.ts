import './tracer';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import compression from 'compression';
import express from 'express';
import { WINSTON_MODULE_NEST_PROVIDER } from 'nest-winston';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';

// Swagger lists every route and lets anyone try them, so it is never served in production.
function enableSwagger(app: NestExpressApplication): void {
  app.use(
    '/api',
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: [`'self'`],
          styleSrc: [`'self'`, `'unsafe-inline'`],
          imgSrc: [`'self'`, 'data:', 'validator.swagger.io'],
          scriptSrc: [`'self'`, `'unsafe-inline'`],
        },
      },
    }),
  );

  const config = new DocumentBuilder()
    .setTitle('Access Monitor Server')
    .setDescription('The Access Monitor Server API description')
    .setVersion('2.0')
    .addTag('website')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api', app, document);
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    bodyParser: false,
  });
  // Behind Nginx/Cloudflare, req.ip is the client's real IP only when trust proxy is enabled.
  // TRUST_PROXY: number of hops (e.g. 1), 'true', or a list of CIDRs. Disabled by default.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    app.set(
      'trust proxy',
      /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'true' ? true : trustProxy,
    );
  }
  const logger = app.get(WINSTON_MODULE_NEST_PROVIDER);
  app.useLogger(logger);

  const configService = app.get(ConfigService);
  const originsRaw = configService.get<string>('ALLOWED_ORIGINS');
  const allowedOrigins = originsRaw
    ?.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (!allowedOrigins?.length) {
    logger.warn(
      'SECURITY WARNING: ALLOWED_ORIGINS is not defined or empty. CORS accepts any origin.',
    );
  }

  app.enableCors({
    origin: allowedOrigins?.length ? allowedOrigins : true,
    methods: 'GET,HEAD,POST,OPTIONS',
  });

  const compressible: compression.CompressionFilter = (req, res) =>
    String(res.getHeader('Content-Type') ?? '').includes('text/event-stream')
      ? false
      : compression.filter(req, res);
  app.use(compression({ filter: compressible }));
  app.use(helmet());
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ limit: '2mb', extended: true }));

  app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER));

  if (configService.get<string>('NODE_ENV') !== 'production') {
    enableSwagger(app);
  }
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000);

  logger.log(`Application is running on: ${await app.getUrl()}`);
  logger.log(`Application is running on port: ${process.env.PORT ?? 3000}`);
}
bootstrap();

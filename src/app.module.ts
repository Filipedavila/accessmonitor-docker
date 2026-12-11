import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module';
import { AmpModule } from './amp/amp.module';
import { APP_GUARD } from '@nestjs/core/constants';
import { ConfigAppModule } from './core/config-app/config-app.module';
import winston from 'winston';
import { WinstonModule, utilities as nestWinstonModuleUtilities } from 'nest-winston';
import { ThrottlerModule } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import { CustomThrottlerGuard } from './core/guard/custom-throttler.guard';
import { TelemetryShutdown } from './core/telemetry/telemetry-shutdown.service';

@Module({
  imports: [
    ConfigAppModule,
    CoreModule,
    AmpModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigAppModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const isEnabled = configService.get<boolean>('RATE_LIMIT_ENABLED');
        const ttl = configService.get<number>('RATE_LIMIT_TTL');
        const limit = configService.get<number>('RATE_LIMIT_LIMIT');

        return {
          throttlers: [
            {
              name: 'global',
              ttl: ttl ?? 60000,
              limit: isEnabled ? (limit ?? 100) : 1000000000,
            },
          ],
        };
      },
    }),
    WinstonModule.forRoot({
      transports: [
        new winston.transports.Console({
          format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.ms(),
            nestWinstonModuleUtilities.format.nestLike('accessmonitor-server', {
              // options
            }),
          ),
        }),
      ],
      // options
    }),
  ],
  controllers: [],
  providers: [
    TelemetryShutdown,
    {
      provide: APP_GUARD,
      useClass: CustomThrottlerGuard,
    },
  ],
})
export class AppModule {}

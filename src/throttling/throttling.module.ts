import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import type { Env } from '../config/env.js';
import { RateLimitGuard } from './rate-limit.guard.js';
import { DEFAULT_LIMIT } from './rate-limits.js';

/**
 * Request rate limits for the whole API (@nestjs/throttler, no external
 * service). Counters live in this process's memory: enough for one server.
 * With more than one instance they would need a shared store (Redis).
 *
 * It must be imported AFTER AuthModule: global guards run in that order, and
 * the per-person limits need the session that SessionGuard leaves on the
 * request.
 *
 * Counted per IP (req.ip). Behind the hosting's proxy, Express needs
 * `trust proxy` so req.ip is the client's and not the proxy's: set it up
 * with the deploy.
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        throttlers: [{ name: 'default', ...DEFAULT_LIMIT }],
        skipIf: () => !config.get('RATE_LIMIT_ENABLED', { infer: true }),
      }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: RateLimitGuard }],
})
export class ThrottlingModule {}

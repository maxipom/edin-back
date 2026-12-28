import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import type { Express } from 'express';
import type { Env } from './config/env.js';

/**
 * HTTP app configuration that doesn't depend on modules. Used by main.ts and
 * by the e2e tests, so the tests exercise the same setup that runs for real.
 */
export function configureApp(app: INestApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  // CORS: browsers block responses from another origin unless the backend
  // allows them. Only the origins in CORS_ORIGINS are allowed.
  // credentials: true lets the browser send cookies, which the httpOnly
  // session cookie needs (ADR-004).
  app.enableCors({
    origin: config.get('CORS_ORIGINS', { infer: true }),
    credentials: true,
    // The browser hides it otherwise, and it has the name of the file.
    exposedHeaders: ['Content-Disposition'],
  });

  // Real client IP behind the hosting's proxy (rate limits, activity log).
  const proxies = config.get('TRUST_PROXY', { infer: true }) ?? 0;
  if (proxies > 0) {
    (app.getHttpAdapter().getInstance() as Express).set('trust proxy', proxies);
  }

  // Parses the Cookie header into req.cookies (where SessionGuard looks for
  // the session).
  app.use(cookieParser());
}

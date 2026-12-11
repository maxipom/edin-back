import { Module, type Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { AuthController } from './auth.controller.js';
import type { Env } from '../config/env.js';
import { AuthService } from './auth.service.js';
import { GoogleStrategy } from './google.strategy.js';
import { LocalStrategy } from './local.strategy.js';
import { SessionGuard } from './session.guard.js';
import { SessionsService } from './sessions.service.js';
import { TermsModule } from '../terms/terms.module.js';

/**
 * Creates GoogleStrategy only if the Google client is configured. A plain
 * class provider would always be instantiated, and passport-google-oauth20
 * throws on startup without a clientID. With a factory the app starts
 * without Google (e.g. in CI) and GoogleAuthGuard answers GOOGLE_UNAVAILABLE.
 */
const googleStrategyProvider: Provider = {
  provide: GoogleStrategy,
  inject: [AuthService, ConfigService],
  useFactory: (auth: AuthService, config: ConfigService<Env, true>) => {
    const clientID = config.get('GOOGLE_CLIENT_ID', { infer: true });
    const clientSecret = config.get('GOOGLE_CLIENT_SECRET', { infer: true });
    if (!clientID || !clientSecret) return null;
    return new GoogleStrategy(auth, {
      clientID,
      clientSecret,
      callbackURL: config.get('GOOGLE_CALLBACK_URL', { infer: true }),
      production: config.get('NODE_ENV', { infer: true }) === 'production',
    });
  },
};

@Module({
  imports: [PassportModule, ActivityLogModule, TermsModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    SessionsService,
    LocalStrategy,
    googleStrategyProvider,
    // Registered as APP_GUARD, SessionGuard runs on EVERY endpoint of the app
    // (not just this module's). To open one up: @Public().
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
  exports: [SessionsService],
})
export class AuthModule {}

import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { type Profile, Strategy } from 'passport-google-oauth20';
import { AuthService, type GoogleAccount } from './auth.service.js';
import { CookieStateStore } from './oauth-state-store.js';
import { originOf } from './request-origin.js';
import type { SessionUser } from './session-user.js';

export interface GoogleStrategyOptions {
  clientID: string;
  clientSecret: string;
  callbackURL: string;
  production: boolean;
}

/**
 * Passport "google" strategy (ADR-004), next to the local one.
 *
 * Flow:
 * 1. GET /auth/google → this strategy redirects the browser to Google.
 * 2. The person picks an account; Google redirects to /auth/google/callback
 *    with a one-time `code`.
 * 3. The strategy exchanges the code for the profile (server to server, with
 *    the client secret) and calls `validate`. Whatever it returns ends up in
 *    `req.user`, as with the local strategy.
 *
 * It's created by a factory in AuthModule only when the Google client is
 * configured (see `googleStrategyProvider`).
 */
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(
    private readonly auth: AuthService,
    options: GoogleStrategyOptions,
  ) {
    super({
      clientID: options.clientID,
      clientSecret: options.clientSecret,
      callbackURL: options.callbackURL,
      // Only what we need: the email (to find the member) and basic profile.
      scope: ['email', 'profile'],
      store: new CookieStateStore(options.production),
      passReqToCallback: true,
    });
  }

  validate(
    req: Request,
    _accessToken: string,
    _refreshToken: string,
    profile: Profile,
  ): Promise<SessionUser> {
    // We don't keep Google's tokens: we only use Google to know who it is.
    return this.auth.validateGoogleAccount(
      googleAccountOf(profile),
      originOf(req),
    );
  }
}

/** The part of Google's profile we use. */
export function googleAccountOf(
  profile: Pick<Profile, 'emails'>,
): GoogleAccount {
  const email = profile.emails?.[0];
  return { email: email?.value, emailVerified: email?.verified === true };
}

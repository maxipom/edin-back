import { type ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import type { Env } from '../config/env.js';
import { AuthError, type AuthErrorCode } from './auth-error.js';

/** Why Google login failed, left on the request for the controller. */
export interface GoogleAuthFailure {
  code: AuthErrorCode;
  /** AuthService already wrote it to the activity log. */
  logged: boolean;
}

export type GoogleAuthRequest = Request & {
  googleAuthFailure?: GoogleAuthFailure;
};

/**
 * Runs the Google strategy on /auth/google and /auth/google/callback.
 *
 * Unlike LocalAuthGuard it never throws: Google login happens through
 * browser redirects (not fetch), so an error as JSON would leave the person
 * looking at a blank page. Instead it lets the request through with
 * `req.googleAuthFailure` set, and the controller redirects to the front
 * end's /login?error=CODE.
 */
@Injectable()
export class GoogleAuthGuard extends AuthGuard('google') {
  private readonly configured: boolean;

  constructor(config: ConfigService<Env, true>) {
    super();
    this.configured = Boolean(config.get('GOOGLE_CLIENT_ID', { infer: true }));
  }

  override async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (!this.configured) {
      const req = ctx.switchToHttp().getRequest<GoogleAuthRequest>();
      req.googleAuthFailure = { code: 'GOOGLE_UNAVAILABLE', logged: false };
      return true;
    }
    return (await super.canActivate(ctx)) as boolean;
  }

  /** Always asks which account to use, so a shared computer doesn't pick one silently. */
  override getAuthenticateOptions() {
    return { prompt: 'select_account', session: false };
  }

  override handleRequest<T>(
    err: unknown,
    user: T | false,
    _info: unknown,
    ctx: ExecutionContext,
  ): T {
    if (user) return user;
    const req = ctx.switchToHttp().getRequest<GoogleAuthRequest>();
    if (err instanceof AuthError) {
      req.googleAuthFailure = { code: err.code, logged: true };
    } else {
      // No error and no user: Google's access_denied (the person cancelled)
      // or a `state` that didn't match. Any other error comes from Google.
      const cancelled = !err && req.query['error'] === 'access_denied';
      req.googleAuthFailure = {
        code: cancelled ? 'GOOGLE_CANCELLED' : 'GOOGLE_FAILED',
        logged: false,
      };
    }
    return null as T;
  }
}

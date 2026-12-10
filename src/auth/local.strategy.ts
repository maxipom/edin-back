import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { Strategy } from 'passport-local';
import { AuthService } from './auth.service.js';
import { originOf } from './request-origin.js';
import type { SessionUser } from './session-user.js';

/**
 * Passport "local" strategy (ADR-004): reads `email` and `password` from the
 * body and delegates validation to AuthService. Whatever `validate` returns
 * ends up in `req.user`. Google will be another strategy next to this one.
 */
@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly auth: AuthService) {
    super({
      usernameField: 'email',
      passwordField: 'password',
      passReqToCallback: true,
    });
  }

  validate(
    req: Request,
    email: string,
    password: string,
  ): Promise<SessionUser> {
    return this.auth.validateCredentials(email, password, originOf(req));
  }
}

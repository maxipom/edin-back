import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { AuthError } from './auth-error.js';

/** Runs Passport's local strategy before the login handler. */
@Injectable()
export class LocalAuthGuard extends AuthGuard('local') {
  /**
   * Passport calls this with the strategy's result. If the email or password
   * was missing there is neither an error nor a user: we answer with the
   * generic error instead of Nest's default empty 401.
   */
  override handleRequest<T>(err: unknown, user: T | false): T {
    if (err) throw err;
    if (!user) throw new AuthError('INVALID_CREDENTIALS');
    return user;
  }
}

import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthError } from './auth-error.js';
import { IS_PUBLIC } from './decorators.js';
import { originOf } from './request-origin.js';
import { SESSION_COOKIE } from './session-cookie.js';
import { SessionsService, type ValidSession } from './sessions.service.js';

/**
 * Global guard: only lets through requests with a valid session cookie,
 * except endpoints marked with @Public(). Leaves the session in `req.session`.
 * Role permissions will be another guard that runs after this one.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx
      .switchToHttp()
      .getRequest<Request & { session?: ValidSession }>();
    const cookies = req.cookies as Record<string, string | undefined>;
    const token = cookies[SESSION_COOKIE];
    if (!token) throw new AuthError('UNAUTHENTICATED');

    req.session = await this.sessions.validate(token, originOf(req));
    return true;
  }
}

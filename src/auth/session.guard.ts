import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthError } from './auth-error.js';
import { ALLOWS_PENDING_TERMS, IS_PUBLIC } from './decorators.js';
import { originOf } from './request-origin.js';
import { SESSION_COOKIE } from './session-cookie.js';
import { SessionsService, type ValidSession } from './sessions.service.js';

/**
 * Global guard: only lets through requests with a valid session cookie,
 * except endpoints marked with @Public(). Leaves the session in `req.session`.
 * Role permissions are another guard that runs after this one. It also
 * holds back people who still have to accept the terms in force (HU-03).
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

    // Terms in force not accepted yet (HU-03, criterion 12): only the
    // endpoints marked @AllowPendingTerms() work.
    const allowed = this.reflector.getAllAndOverride<boolean>(
      ALLOWS_PENDING_TERMS,
      [ctx.getHandler(), ctx.getClass()],
    );
    if (req.session.user.pendingTerms && !allowed) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'TERMS_PENDING',
        message: 'TERMS_PENDING',
      });
    }
    return true;
  }
}

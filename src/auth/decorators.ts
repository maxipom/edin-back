import {
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import type { Request } from 'express';
import type { ValidSession } from './sessions.service.js';

export const IS_PUBLIC = 'isPublic';

/**
 * Marks an endpoint as reachable without a session. Everything requires a
 * session by default (SessionGuard is global): if someone forgets to protect
 * a new endpoint, it stays closed instead of open.
 */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Injects the session validated by SessionGuard into a handler parameter. */
export const CurrentSession = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): ValidSession => {
    const req = ctx
      .switchToHttp()
      .getRequest<Request & { session?: ValidSession }>();
    if (!req.session)
      throw new Error('CurrentSession used without SessionGuard');
    return req.session;
  },
);

import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { ActivityLogService } from '../activity-log/activity-log.service.js';
import type { Env } from '../config/env.js';
import { CurrentSession, Public } from './decorators.js';
import { LocalAuthGuard } from './local-auth.guard.js';
import { originOf } from './request-origin.js';
import { SESSION_COOKIE, sessionCookieOptions } from './session-cookie.js';
import type { SessionUser } from './session-user.js';
import { SessionsService, type ValidSession } from './sessions.service.js';

interface SessionResponse {
  user: SessionUser;
  /** So the front end applies the same idle timeout. */
  idleMinutes: number;
}

@Controller('auth')
export class AuthController {
  private readonly production: boolean;

  constructor(
    private readonly sessions: SessionsService,
    private readonly activityLog: ActivityLogService,
    config: ConfigService<Env, true>,
  ) {
    this.production = config.get('NODE_ENV', { infer: true }) === 'production';
  }

  /**
   * POST /auth/login  { email, password }
   * LocalAuthGuard validates the credentials before we get here; if we do,
   * `req.user` is the user. We open the session and send the cookie.
   */
  @Public()
  @UseGuards(LocalAuthGuard)
  @Post('login')
  @HttpCode(200)
  async login(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const user = req.user as SessionUser;
    const origin = originOf(req);
    const { token, sessionId } = await this.sessions.open(user.id, origin);
    await this.activityLog.record({
      actorId: user.personId,
      action: 'login',
      entity: 'Session',
      entityId: sessionId,
      outcome: 'success',
      details: 'email and password',
      origin,
    });
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions(this.production));
    return { user, idleMinutes: this.sessions.idleMinutes };
  }

  /**
   * POST /auth/logout  { reason?: "idle" }
   * Ends the session in the database (it stops working even if someone
   * copied the cookie) and tells the browser to delete the cookie.
   */
  @Post('logout')
  @HttpCode(204)
  async logout(
    @CurrentSession() session: ValidSession,
    @Body() body: { reason?: unknown } | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const reason = body?.reason === 'idle' ? 'IDLE_TIMEOUT' : 'LOGOUT';
    await this.sessions.end(session.sessionId, reason, originOf(req));
    res.clearCookie(SESSION_COOKIE, sessionCookieOptions(this.production));
  }

  /** GET /auth/me → who is logged in (401 if there is no valid session). */
  @Get('me')
  me(@CurrentSession() session: ValidSession): SessionResponse {
    return { user: session.user, idleMinutes: this.sessions.idleMinutes };
  }
}

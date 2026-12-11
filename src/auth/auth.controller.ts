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
import {
  GoogleAuthGuard,
  type GoogleAuthRequest,
} from './google-auth.guard.js';
import { LocalAuthGuard } from './local-auth.guard.js';
import { originOf } from './request-origin.js';
import { SESSION_COOKIE, sessionCookieOptions } from './session-cookie.js';
import type { SessionUser } from './session-user.js';
import { SessionsService, type ValidSession } from './sessions.service.js';
import { LoginRateLimit } from '../throttling/rate-limits.js';

interface SessionResponse {
  user: SessionUser;
  /** So the front end applies the same idle timeout. */
  idleMinutes: number;
}

@Controller('auth')
export class AuthController {
  private readonly production: boolean;
  private readonly frontendUrl: string;

  constructor(
    private readonly sessions: SessionsService,
    private readonly activityLog: ActivityLogService,
    config: ConfigService<Env, true>,
  ) {
    this.production = config.get('NODE_ENV', { infer: true }) === 'production';
    this.frontendUrl = config.get('FRONTEND_URL', { infer: true });
  }

  /**
   * POST /auth/login  { email, password }
   * LocalAuthGuard validates the credentials before we get here; if we do,
   * `req.user` is the user. We open the session and send the cookie.
   */
  @Public()
  @LoginRateLimit()
  @UseGuards(LocalAuthGuard)
  @Post('login')
  @HttpCode(200)
  async login(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const user = req.user as SessionUser;
    await this.startSession(user, 'email and password', req, res);
    return { user, idleMinutes: this.sessions.idleMinutes };
  }

  /**
   * GET /auth/google → the front end's "Continue with Google" button is a
   * plain link here (not a fetch). GoogleAuthGuard redirects the browser to
   * Google, so this handler only runs if Google login is not configured.
   */
  @Public()
  @UseGuards(GoogleAuthGuard)
  @Get('google')
  startGoogleLogin(@Req() req: GoogleAuthRequest, @Res() res: Response): void {
    const code = req.googleAuthFailure?.code ?? 'GOOGLE_FAILED';
    res.redirect(this.frontend(`/login?error=${code}`));
  }

  /**
   * GET /auth/google/callback → Google sends the browser back here.
   * Success: opens the session, sets the cookie and redirects to the home
   * page of the user's role (criterion 11). Failure: redirects to
   * /login?error=CODE so the front end shows the matching notice.
   */
  @Public()
  @UseGuards(GoogleAuthGuard)
  @Get('google/callback')
  async finishGoogleLogin(
    @Req() req: GoogleAuthRequest,
    @Res() res: Response,
  ): Promise<void> {
    const failure = req.googleAuthFailure;
    if (failure || !req.user) {
      const code = failure?.code ?? 'GOOGLE_FAILED';
      if (!failure?.logged) {
        // Failures nobody logged yet (cancelled, Google error): criterion 14.
        await this.activityLog.record({
          actorId: null,
          action: 'login_failed',
          entity: 'User',
          outcome: 'denied',
          details: `google: ${code}`,
          origin: originOf(req),
        });
      }
      res.redirect(this.frontend(`/login?error=${code}`));
      return;
    }
    const user = req.user as SessionUser;
    await this.startSession(user, 'google', req, res);
    res.redirect(this.frontend(user.homePath));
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

  /** Opens the session, logs the login and sets the cookie (both login methods). */
  private async startSession(
    user: SessionUser,
    method: 'email and password' | 'google',
    req: Request,
    res: Response,
  ): Promise<void> {
    const origin = originOf(req);
    const { token, sessionId } = await this.sessions.open(user.id, origin);
    await this.activityLog.record({
      actorId: user.personId,
      action: 'login',
      entity: 'Session',
      entityId: sessionId,
      outcome: 'success',
      details: method,
      origin,
    });
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions(this.production));
  }

  /** Absolute front-end URL. Paths are always ours, never taken from the request. */
  private frontend(path: string): string {
    return new URL(path, this.frontendUrl).toString();
  }
}

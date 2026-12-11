import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession, Public } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import { SESSION_COOKIE } from '../auth/session-cookie.js';
import {
  SessionsService,
  type ValidSession,
} from '../auth/sessions.service.js';
import { fieldValidationPipe } from '../common/field-validation.pipe.js';
import {
  PasswordResetLinkRateLimit,
  PasswordResetRequestRateLimit,
} from '../throttling/rate-limits.js';
import {
  type RequestResetInput,
  requestResetSchema,
  type ResetPasswordInput,
  resetPasswordSchema,
} from './password-reset.schemas.js';
import { PasswordResetService } from './password-reset.service.js';

/**
 * "Forgot my password" (HU-04). Asking for the link is public (or from the
 * signing modal, with a session); the link's endpoints are public too: the
 * token in the URL is the credential, and they answer 410
 * RESET_LINK_INVALID once it expired, was used or was replaced.
 */
@Controller('password-reset')
export class PasswordResetController {
  constructor(
    private readonly passwordReset: PasswordResetService,
    private readonly sessions: SessionsService,
  ) {}

  /**
   * POST /password-reset { email } → 202, always, whether the email is a
   * member's or not (criterion 4). 429 RATE_LIMITED after 5 in an hour.
   */
  @Post()
  @Public()
  @HttpCode(202)
  @PasswordResetRequestRateLimit()
  request(
    @Body({ schema: requestResetSchema, pipes: [fieldValidationPipe] })
    body: RequestResetInput,
    @Req() req: Request,
  ): void {
    this.passwordReset.requestByEmail(body.email, originOf(req));
  }

  /**
   * POST /password-reset/me → 202 { email: "sa***@centro.com.ar" }.
   * From the signing modal: the link goes to the session's own account
   * (criterion 3).
   */
  @Post('me')
  @HttpCode(202)
  @PasswordResetRequestRateLimit()
  requestForMe(
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<{ email: string }> {
    return this.passwordReset.requestForUser(session.user.id, originOf(req));
  }

  /** GET /password-reset/:token → { email } of the account (criterion 8). */
  @Get(':token')
  @Public()
  @PasswordResetLinkRateLimit()
  view(@Param('token') token: string): Promise<{ email: string }> {
    return this.passwordReset.view(token);
  }

  /**
   * POST /password-reset/:token { password } → 200 { signedIn }.
   * signedIn: this browser has an open session of the same person, which is
   * kept (the rest are closed), so the front end goes back into EDIN instead
   * of to the login screen (criterion 10).
   */
  @Post(':token')
  @Public()
  @HttpCode(200)
  @PasswordResetLinkRateLimit()
  async reset(
    @Param('token') token: string,
    @Body({ schema: resetPasswordSchema, pipes: [fieldValidationPipe] })
    body: ResetPasswordInput,
    @Req() req: Request,
  ): Promise<{ signedIn: boolean }> {
    const current = await this.currentSession(req);
    return this.passwordReset.reset(
      token,
      body.password,
      originOf(req),
      current && { sessionId: current.sessionId, userId: current.user.id },
    );
  }

  /**
   * The session in this browser, if any and still valid (the route is
   * public). Same check as SessionGuard: an idle session found here is
   * ended and logged, as it would be on any other request.
   */
  private async currentSession(req: Request): Promise<ValidSession | null> {
    const cookies = req.cookies as Record<string, string | undefined>;
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    try {
      return await this.sessions.validate(token, originOf(req));
    } catch {
      return null;
    }
  }
}

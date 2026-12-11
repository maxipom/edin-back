import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { Public } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import {
  SESSION_COOKIE,
  sessionCookieOptions,
} from '../auth/session-cookie.js';
import type { SessionResponse } from '../auth/session-user.js';
import { SessionsService } from '../auth/sessions.service.js';
import { fieldValidationPipe } from '../common/field-validation.pipe.js';
import type { Env } from '../config/env.js';
import { OnboardingRateLimit } from '../throttling/rate-limits.js';
import {
  type AcceptTermsInput,
  acceptTermsSchema,
} from '../terms/terms.schemas.js';
import {
  type CreatePasswordInput,
  createPasswordSchema,
} from './onboarding.schemas.js';
import {
  type InvitationView,
  type OnboardingStep,
  OnboardingService,
} from './onboarding.service.js';

/**
 * First login from the invitation link (HU-03). Public: the token in the
 * URL is the credential. Every endpoint answers 410 INVITATION_INVALID if
 * the link expired, was used or was replaced by a resend.
 */
@Controller('invitations/:token')
@Public()
export class OnboardingController {
  private readonly production: boolean;

  constructor(
    private readonly onboarding: OnboardingService,
    private readonly sessions: SessionsService,
    config: ConfigService<Env, true>,
  ) {
    this.production = config.get('NODE_ENV', { infer: true }) === 'production';
  }

  /** GET /invitations/:token → welcome data, pending step and terms text. */
  @Get()
  @OnboardingRateLimit()
  view(@Param('token') token: string): Promise<InvitationView> {
    return this.onboarding.view(token);
  }

  /** POST /invitations/:token/terms { version } → { step: "password" } */
  @Post('terms')
  @HttpCode(200)
  @OnboardingRateLimit()
  acceptTerms(
    @Param('token') token: string,
    @Body({ schema: acceptTermsSchema, pipes: [fieldValidationPipe] })
    body: AcceptTermsInput,
    @Req() req: Request,
  ): Promise<{ step: OnboardingStep }> {
    return this.onboarding.acceptTerms(token, body.version, originOf(req));
  }

  /**
   * POST /invitations/:token/password { password }
   * 200 → the session, already open (cookie set): the person goes straight
   * to their home page (criterion 10). 409 TERMS_STEP_MISSING if step 1 is missing
   * (not TERMS_PENDING: that one is the 403 for a signed-in person).
   */
  @Post('password')
  @HttpCode(200)
  @OnboardingRateLimit()
  async createPassword(
    @Param('token') token: string,
    @Body({ schema: createPasswordSchema, pipes: [fieldValidationPipe] })
    body: CreatePasswordInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const origin = originOf(req);
    const user = await this.onboarding.createPassword(
      token,
      body.password,
      origin,
    );
    const sessionToken = await this.sessions.start(user, 'first login', origin);
    res.cookie(
      SESSION_COOKIE,
      sessionToken,
      sessionCookieOptions(this.production),
    );
    return { user, idleMinutes: this.sessions.idleMinutes };
  }
}

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Req,
  StreamableFile,
} from '@nestjs/common';
import type { Request } from 'express';
import { AllowPendingTerms, CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import { fieldValidationPipe } from '../common/field-validation.pipe.js';
import { type AcceptTermsInput, acceptTermsSchema } from './terms.schemas.js';
import { type AcceptedTerms, TermsService } from './terms.service.js';

/**
 * Terms for people already signed in: after the text changes, the next login
 * shows only this step (HU-03, criterion 12).
 */
@Controller('terms')
@AllowPendingTerms()
export class TermsController {
  constructor(private readonly terms: TermsService) {}

  /** GET /terms/current → { version, text, accepted } */
  @Get('current')
  async current(@CurrentSession() session: ValidSession) {
    const terms = await this.terms.current();
    if (!terms) throw new NotFoundException();
    return {
      version: terms.version,
      text: terms.text,
      accepted: !session.user.pendingTerms,
    };
  }

  /** POST /terms/acceptance { version } → 204 · 409 TERMS_OUTDATED */
  @Post('acceptance')
  @HttpCode(204)
  async accept(
    @Body({ schema: acceptTermsSchema, pipes: [fieldValidationPipe] })
    body: AcceptTermsInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    await this.terms.accept(session.user, body.version, originOf(req));
  }

  /** GET /terms/accepted → the versions I accepted, newest first (HU-52). */
  @Get('accepted')
  accepted(@CurrentSession() session: ValidSession): Promise<AcceptedTerms[]> {
    return this.terms.accepted(session.user.id);
  }

  /**
   * GET /terms/accepted/:version/pdf → the PDF of a version I accepted
   * (HU-52, criterion 5). 404 for any other version.
   */
  @Get('accepted/:version/pdf')
  @Header('Content-Type', 'application/pdf')
  @Header('Cache-Control', 'no-store')
  async pdf(
    @Param('version') version: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<StreamableFile> {
    const file = await this.terms.pdf(session.user, version, originOf(req));
    // Only letters, digits, dots and dashes in the file name.
    const safe = version.replace(/[^\w.-]/g, '_');
    return new StreamableFile(file, {
      disposition: `attachment; filename="terminos-edin-${safe}.pdf"`,
    });
  }
}

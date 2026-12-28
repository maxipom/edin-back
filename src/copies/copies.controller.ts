import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  StreamableFile,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import type { SignerView } from '../signatures/signing.service.js';
import { SignRateLimit } from '../throttling/rate-limits.js';
import {
  type CopyRequestInput,
  copyRequestSchema,
  fieldValidationPipe,
  type IssueCopyInput,
  issueCopySchema,
} from './copies.schemas.js';
import { CopiesService } from './copies.service.js';
import { CopyRequestsService } from './copy-requests.service.js';

/**
 * Copies of the clinical record (HU-28, HU-29). Therapists ask for them and
 * never get the file; only Dirección (records.copy_issue) does.
 */
@Controller()
export class CopiesController {
  constructor(
    private readonly requests: CopyRequestsService,
    private readonly copies: CopiesService,
  ) {}

  /**
   * POST /clinical-records/:id/copy-requests { requester, reason }
   * → 204. 403 RECORD_FORBIDDEN · 409 COPY_PENDING, whoever sent it.
   */
  @Post('clinical-records/:id/copy-requests')
  @HttpCode(204)
  request(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: copyRequestSchema, pipes: [fieldValidationPipe] })
    body: CopyRequestInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.requests.create(id, body, session.user, originOf(req));
  }

  /** POST /copy-requests/:id/cancel → 204. 409 COPY_REQUEST_CHANGED. */
  @Post('copy-requests/:id/cancel')
  @HttpCode(204)
  cancel(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.requests.cancel(id, session.user, originOf(req));
  }

  /** POST /copy-requests/:id/discard → 204. 409 COPY_REQUEST_CHANGED. */
  @Post('copy-requests/:id/discard')
  @HttpCode(204)
  discard(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.requests.discard(id, session.user, originOf(req));
  }

  /** GET /clinical-records/:id/copies/signer → what "Confirmá tu firma" shows. */
  @Get('clinical-records/:id/copies/signer')
  signer(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<SignerView> {
    return this.copies.signer(id, session, originOf(req));
  }

  /**
   * POST /clinical-records/:id/copies { copyRequestId, requester, reason,
   * authorizationSeen?, password? } → the PDF of that record. 400 VALIDATION
   * { fields } · 423 SIGNING_PAUSED · 409 COPY_REQUEST_CHANGED.
   */
  @Post('clinical-records/:id/copies')
  @HttpCode(200)
  @SignRateLimit()
  @Header('Content-Type', 'application/pdf')
  @Header('Cache-Control', 'no-store')
  async issue(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: issueCopySchema, pipes: [fieldValidationPipe] })
    body: IssueCopyInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<StreamableFile> {
    const { file, fileName } = await this.copies.issue(
      id,
      body,
      session,
      originOf(req),
    );
    return new StreamableFile(file, {
      // Names have accents, and people write anything in them (RFC 5987).
      disposition: `attachment; filename="historia-clinica.pdf"; filename*=UTF-8''${encodeRfc5987(fileName)}`,
    });
  }
}

const encodeRfc5987 = (name: string) =>
  encodeURIComponent(name.replace(/[/\\:*?"<>|]/g, ' ')).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

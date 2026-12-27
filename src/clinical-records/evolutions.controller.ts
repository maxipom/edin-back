import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import { DraftSaveRateLimit } from '../throttling/rate-limits.js';
import {
  fieldValidationPipe,
  type NewDraftInput,
  newDraftSchema,
  type SaveDraftInput,
  saveDraftSchema,
} from './clinical-records.schemas.js';
import {
  DraftsService,
  type EvolutionSheet,
  type SavedDraft,
} from './drafts.service.js';

/**
 * Writing evolutions (HU-25). Who may depends on the record, not only on a
 * permission, so the services check it: 403 RECORD_FORBIDDEN for anyone but
 * the treating therapist, 409 RECORD_CLOSED once it's closed.
 */
@Controller('clinical-records/:id')
export class EvolutionsController {
  constructor(private readonly drafts: DraftsService) {}

  /** GET …/drafts/current → the sheet, with their draft if there is one. */
  @Get('drafts/current')
  sheet(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<EvolutionSheet> {
    return this.drafts.sheet(id, session.user, originOf(req));
  }

  /**
   * POST …/drafts { format, modality, sessionDate?, texts } → 201.
   * 400 VALIDATION { fields } · 409 DRAFT_CHANGED if there is one already.
   */
  @Post('drafts')
  @DraftSaveRateLimit()
  create(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: newDraftSchema, pipes: [fieldValidationPipe] })
    body: NewDraftInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<SavedDraft> {
    return this.drafts.create(id, body, session.user, originOf(req));
  }

  /**
   * PATCH …/drafts/:draftId { version, …the sheet } → the new version.
   * 409 DRAFT_CHANGED if it was saved, signed or discarded elsewhere.
   */
  @Patch('drafts/:draftId')
  @DraftSaveRateLimit()
  save(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('draftId', new ParseUUIDPipe()) draftId: string,
    @Body({ schema: saveDraftSchema, pipes: [fieldValidationPipe] })
    body: SaveDraftInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<SavedDraft> {
    return this.drafts.save(id, draftId, body, session.user, originOf(req));
  }

  /** POST …/drafts/:draftId/discard → 204. */
  @Post('drafts/:draftId/discard')
  @HttpCode(204)
  discard(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('draftId', new ParseUUIDPipe()) draftId: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.drafts.discard(id, draftId, session.user, originOf(req));
  }
}

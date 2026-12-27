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
import type { SignerView } from '../signatures/signing.service.js';
import {
  DraftSaveRateLimit,
  SignRateLimit,
} from '../throttling/rate-limits.js';
import type { ClarificationNoteView } from './clinical-records.service.js';
import {
  fieldValidationPipe,
  type NewDraftInput,
  newDraftSchema,
  type NewNoteInput,
  newNoteSchema,
  type SaveDraftInput,
  saveDraftSchema,
  type SignDraftInput,
  signDraftSchema,
} from './clinical-records.schemas.js';
import {
  DraftsService,
  type EvolutionSheet,
  type SavedDraft,
} from './drafts.service.js';
import { EvolutionsService } from './evolutions.service.js';

/**
 * Writing and signing evolutions (HU-25 to HU-27). Who may depends on the record, not only on a
 * permission, so the services check it: 403 RECORD_FORBIDDEN for anyone but
 * the treating therapist, 409 RECORD_CLOSED once it's closed.
 */
@Controller('clinical-records/:id')
export class EvolutionsController {
  constructor(
    private readonly drafts: DraftsService,
    private readonly evolutions: EvolutionsService,
  ) {}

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

  /** GET …/signer → what "Confirmá tu firma" shows (HU-26, criterion 1). */
  @Get('signer')
  signer(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<SignerView> {
    return this.evolutions.signer(id, session, originOf(req));
  }

  /**
   * POST …/drafts/:draftId/sign { version, password? } → 204.
   * 400 VALIDATION { fields.password, attemptsLeft } · 423 SIGNING_PAUSED ·
   * 409 DRAFT_CHANGED | RECORD_CLOSED.
   */
  @Post('drafts/:draftId/sign')
  @HttpCode(204)
  @SignRateLimit()
  sign(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('draftId', new ParseUUIDPipe()) draftId: string,
    @Body({ schema: signDraftSchema, pipes: [fieldValidationPipe] })
    body: SignDraftInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.evolutions.sign(id, draftId, body, session, originOf(req));
  }

  /**
   * POST …/evolutions/:evolutionId/notes { id, text, password? } → 201, the
   * note as it's shown (HU-27). Same errors as signing.
   */
  @Post('evolutions/:evolutionId/notes')
  @SignRateLimit()
  addNote(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('evolutionId', new ParseUUIDPipe()) evolutionId: string,
    @Body({ schema: newNoteSchema, pipes: [fieldValidationPipe] })
    body: NewNoteInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<ClarificationNoteView> {
    return this.evolutions.addNote(
      id,
      evolutionId,
      body,
      session,
      originOf(req),
    );
  }
}

import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  type CloseInput,
  closeSchema,
  type DiagnosisInput,
  diagnosisSchema,
  fieldValidationPipe,
} from './clinical-records.schemas.js';
import { type DiagnosisEntry, TreatmentService } from './treatment.service.js';

/**
 * The course of the treatment (HU-60, HU-23, HU-59). As in EvolutionsController, who may
 * depends on the record: 403 RECORD_FORBIDDEN.
 */
@Controller('clinical-records/:id')
export class TreatmentController {
  constructor(private readonly treatment: TreatmentService) {}

  /** GET …/diagnoses → every diagnosis, the one in force first. */
  @Get('diagnoses')
  diagnoses(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<DiagnosisEntry[]> {
    return this.treatment.diagnoses(id, session.user, originOf(req));
  }

  /**
   * POST …/diagnoses { status, text, correctsId? } → 204. 400 VALIDATION {
   * fields.text: REQUIRED | TOO_LONG | UNCHANGED } · 409 RECORD_CLOSED |
   * DIAGNOSIS_CHANGED: the one to correct is no longer the one in force.
   */
  @Post('diagnoses')
  @HttpCode(204)
  recordDiagnosis(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: diagnosisSchema, pipes: [fieldValidationPipe] })
    body: DiagnosisInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.treatment.recordDiagnosis(
      id,
      body,
      session.user,
      originOf(req),
    );
  }

  /** GET …/close-check → { hasDraft }, for the warning in the dialog. */
  @Get('close-check')
  closeCheck(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<{ hasDraft: boolean }> {
    return this.treatment.closeCheck(id, session.user, originOf(req));
  }

  /** POST …/close { reason } → 204. 409 DRAFT_PENDING | ALREADY_CLOSED. */
  @Post('close')
  @HttpCode(204)
  close(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: closeSchema, pipes: [fieldValidationPipe] })
    body: CloseInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.treatment.close(id, body, session.user, originOf(req));
  }

  /**
   * POST …/reopen → 204. 409 ALREADY_OPEN; to Dirección, AREA_TAKEN |
   * THERAPIST_INACTIVE { therapistName }; to the therapist, REOPEN_BLOCKED.
   */
  @Post('reopen')
  @HttpCode(204)
  reopen(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<void> {
    return this.treatment.reopen(id, session.user, originOf(req));
  }
}

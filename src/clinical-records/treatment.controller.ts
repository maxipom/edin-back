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
  type DiagnosisInput,
  diagnosisSchema,
  fieldValidationPipe,
} from './clinical-records.schemas.js';
import { type DiagnosisEntry, TreatmentService } from './treatment.service.js';

/**
 * The course of the treatment (HU-60). As in EvolutionsController, who may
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
   * POST …/diagnoses { status, text } → 204. 400 VALIDATION { fields.text:
   * REQUIRED | TOO_LONG | UNCHANGED } · 409 RECORD_CLOSED.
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
}

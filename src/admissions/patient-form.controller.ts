import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  fieldValidationPipe,
  type NewSectionInput,
  newSectionSchema,
  type SavePatientSectionInput,
  savePatientSectionSchema,
} from './admissions.schemas.js';
import {
  type PatientFormPage,
  PatientFormService,
} from './patient-form.service.js';

const uuid = () => new ParseUUIDPipe();

/**
 * The form of a patient (HU-16). As in the patient's page, who may depends
 * on the patient: 403 PATIENT_FORBIDDEN. Every change answers the whole
 * form, as it's now.
 */
@Controller('patients/:id/form')
export class PatientFormController {
  constructor(private readonly forms: PatientFormService) {}

  /** GET /patients/:id/form?admission= → without it, the latest one. */
  @Get()
  open(
    @Param('id', uuid()) id: string,
    @Query('admission', new ParseUUIDPipe({ optional: true }))
    admissionId: string | undefined,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<PatientFormPage> {
    return this.forms.open(id, admissionId, session.user, originOf(req));
  }

  /**
   * PUT …/:admissionId/sections/:sectionId { answers }. 400 VALIDATION (also
   * LOCKED: only Dirección changes the DNI and the birth date) · 409
   * DNI_TAKEN.
   */
  @Put(':admissionId/sections/:sectionId')
  saveSection(
    @Param('id', uuid()) id: string,
    @Param('admissionId', uuid()) admissionId: string,
    @Param('sectionId', uuid()) sectionId: string,
    @Body({ schema: savePatientSectionSchema, pipes: [fieldValidationPipe] })
    body: SavePatientSectionInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<PatientFormPage> {
    return this.forms.saveSection(
      id,
      admissionId,
      sectionId,
      body,
      session.user,
      originOf(req),
    );
  }

  /** POST …/:admissionId/sections. 409 SECTION_NAME_TAKEN. */
  @Post(':admissionId/sections')
  addSection(
    @Param('id', uuid()) id: string,
    @Param('admissionId', uuid()) admissionId: string,
    @Body({ schema: newSectionSchema, pipes: [fieldValidationPipe] })
    body: NewSectionInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<PatientFormPage> {
    return this.forms.addSection(
      id,
      admissionId,
      body,
      session.user,
      originOf(req),
    );
  }

  /** DELETE …/:admissionId/sections/:sectionId. 409 SECTION_NOT_EMPTY. */
  @Delete(':admissionId/sections/:sectionId')
  removeSection(
    @Param('id', uuid()) id: string,
    @Param('admissionId', uuid()) admissionId: string,
    @Param('sectionId', uuid()) sectionId: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<PatientFormPage> {
    return this.forms.removeSection(
      id,
      admissionId,
      sectionId,
      session.user,
      originOf(req),
    );
  }
}

import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { PermissionGuard, RequirePermission } from '../auth/permissions.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  type ClinicalRecordPage,
  ClinicalRecordsService,
  type EvolutionsPage,
} from './clinical-records.service.js';
import {
  fieldValidationPipe,
  type OpenRecordInput,
  openRecordSchema,
} from './clinical-records.schemas.js';
import { parsePeriod } from './evolution-period.js';
import { NewRecordsService, type RecordOption } from './new-records.service.js';
import {
  type MyPatients,
  type PatientPage,
  PatientsService,
} from './patients.service.js';

/** "Mis pacientes" (HU-20): only for those who treat patients. */
@Controller('my-patients')
@UseGuards(PermissionGuard)
@RequirePermission('records.treat')
export class MyPatientsController {
  constructor(private readonly patients: PatientsService) {}

  /** GET /my-patients → { inTreatment, closed }. */
  @Get()
  list(@CurrentSession() session: ValidSession): Promise<MyPatients> {
    return this.patients.myPatients(session.user);
  }
}

/**
 * Patient page (HU-22). Either records.treat (own patients) or
 * records.view_all (every patient) is enough, so the check is in the
 * service instead of PermissionGuard (which takes one permission).
 */
@Controller('patients')
export class PatientsController {
  constructor(
    private readonly patients: PatientsService,
    private readonly newRecords: NewRecordsService,
  ) {}

  /** GET /patients/:id → 403 PATIENT_FORBIDDEN · 404 NOT_FOUND. */
  @Get(':id')
  page(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<PatientPage> {
    return this.patients.patientPage(id, session.user, originOf(req));
  }

  /**
   * GET /patients/:id/record-options → areas with their therapists, and the
   * record the patient already has open in each (HU-57). Only Dirección.
   */
  @Get(':id/record-options')
  recordOptions(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<RecordOption[]> {
    return this.newRecords.options(id, session.user, originOf(req));
  }

  /**
   * POST /patients/:id/clinical-records { areaId, therapistId } → 201 { id }.
   * 409 THERAPIST_UNAVAILABLE | AREA_TAKEN { clinicalRecordId, area,
   * therapistName }.
   */
  @Post(':id/clinical-records')
  openRecord(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: openRecordSchema, pipes: [fieldValidationPipe] })
    body: OpenRecordInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<{ id: string }> {
    return this.newRecords.open(id, body, session.user, originOf(req));
  }
}

/** Clinical record (HU-24). Same access rule as the patient page. */
@Controller('clinical-records')
export class ClinicalRecordsController {
  constructor(private readonly records: ClinicalRecordsService) {}

  /** GET /clinical-records/:id → header and the first 10 evolutions. */
  @Get(':id')
  open(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<ClinicalRecordPage> {
    return this.records.open(id, session.user, originOf(req));
  }

  /**
   * GET /clinical-records/:id/evolutions → 10 evolutions. `period` filters
   * ("last_3_months", "last_12_months" or a year) and `page` starts at 1.
   */
  @Get(':id/evolutions')
  evolutions(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('page', new ParseIntPipe({ optional: true }))
    page: number | undefined,
    @Query('period') period: unknown,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<EvolutionsPage> {
    return this.records.evolutions(
      id,
      { page: Math.max(1, page ?? 1), period: parsePeriod(period) },
      session.user,
      originOf(req),
    );
  }
}

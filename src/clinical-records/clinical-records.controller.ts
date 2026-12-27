import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { PermissionGuard, RequirePermission } from '../auth/permissions.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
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
  constructor(private readonly patients: PatientsService) {}

  /** GET /patients/:id → 403 PATIENT_FORBIDDEN · 404 NOT_FOUND. */
  @Get(':id')
  page(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<PatientPage> {
    return this.patients.patientPage(id, session.user, originOf(req));
  }
}

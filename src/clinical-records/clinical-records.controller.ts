import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentSession } from '../auth/decorators.js';
import { PermissionGuard, RequirePermission } from '../auth/permissions.js';
import type { ValidSession } from '../auth/sessions.service.js';
import { type MyPatients, PatientsService } from './patients.service.js';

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

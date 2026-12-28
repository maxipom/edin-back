import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { AdmissionAccessService } from './admission-access.service.js';
import { AdmissionOutcomeService } from './admission-outcome.service.js';
import { AdmissionsController } from './admissions.controller.js';
import { AdmissionsListService } from './admissions-list.service.js';
import { AdmissionsService } from './admissions.service.js';
import { PatientFormController } from './patient-form.controller.js';
import { PatientFormService } from './patient-form.service.js';

/** Admisión (Historias clínicas, ADR-001): from the first call to the patient. */
@Module({
  imports: [ActivityLogModule],
  controllers: [AdmissionsController, PatientFormController],
  providers: [
    AdmissionAccessService,
    AdmissionsService,
    AdmissionsListService,
    AdmissionOutcomeService,
    PatientFormService,
  ],
  exports: [AdmissionAccessService],
})
export class AdmissionsModule {}

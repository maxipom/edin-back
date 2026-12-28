import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import {
  ClinicalRecordsController,
  MyPatientsController,
  PatientsController,
} from './clinical-records.controller.js';
import { ClinicalRecordsService } from './clinical-records.service.js';
import { SignaturesModule } from '../signatures/signatures.module.js';
import { DraftsService } from './drafts.service.js';
import { EvolutionsController } from './evolutions.controller.js';
import { EvolutionsService } from './evolutions.service.js';
import { NewRecordsService } from './new-records.service.js';
import { PatientsService } from './patients.service.js';
import { ReadAccessController } from './read-access.controller.js';
import { ReadAccessService } from './read-access.service.js';
import { RecordAccessService } from './record-access.service.js';
import { TreatmentController } from './treatment.controller.js';
import { TreatmentService } from './treatment.service.js';

/** Historias clínicas (ADR-001): patients, records and evolutions. */
@Module({
  imports: [ActivityLogModule, SignaturesModule],
  controllers: [
    MyPatientsController,
    PatientsController,
    ClinicalRecordsController,
    EvolutionsController,
    TreatmentController,
    ReadAccessController,
  ],
  providers: [
    PatientsService,
    NewRecordsService,
    ReadAccessService,
    ClinicalRecordsService,
    RecordAccessService,
    DraftsService,
    EvolutionsService,
    TreatmentService,
  ],
  exports: [RecordAccessService],
})
export class ClinicalRecordsModule {}

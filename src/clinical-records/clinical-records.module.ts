import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import {
  ClinicalRecordsController,
  MyPatientsController,
  PatientsController,
} from './clinical-records.controller.js';
import { ClinicalRecordsService } from './clinical-records.service.js';
import { PatientsService } from './patients.service.js';

/** Historias clínicas (ADR-001): patients, records and evolutions. */
@Module({
  imports: [ActivityLogModule],
  controllers: [
    MyPatientsController,
    PatientsController,
    ClinicalRecordsController,
  ],
  providers: [PatientsService, ClinicalRecordsService],
})
export class ClinicalRecordsModule {}

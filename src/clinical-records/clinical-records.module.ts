import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import {
  MyPatientsController,
  PatientsController,
} from './clinical-records.controller.js';
import { PatientsService } from './patients.service.js';

/** Historias clínicas (ADR-001): patients, records and evolutions. */
@Module({
  imports: [ActivityLogModule],
  controllers: [MyPatientsController, PatientsController],
  providers: [PatientsService],
})
export class ClinicalRecordsModule {}

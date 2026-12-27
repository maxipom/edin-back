import { Module } from '@nestjs/common';
import { MyPatientsController } from './clinical-records.controller.js';
import { PatientsService } from './patients.service.js';

/** Historias clínicas (ADR-001): patients, records and evolutions. */
@Module({
  controllers: [MyPatientsController],
  providers: [PatientsService],
})
export class ClinicalRecordsModule {}

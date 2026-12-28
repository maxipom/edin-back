import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { PatientRegistryController } from './patient-registry.controller.js';
import { PatientRegistryService } from './patient-registry.service.js';

/** "Registro general de pacientes" (HU-21). */
@Module({
  imports: [ActivityLogModule],
  controllers: [PatientRegistryController],
  providers: [PatientRegistryService],
})
export class PatientRegistryModule {}

import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { PatientActivityController } from './patient-activity.controller.js';
import { PatientActivityService } from './patient-activity.service.js';

/** The activity of a patient, for Dirección (HU-32). */
@Module({
  imports: [ActivityLogModule],
  controllers: [PatientActivityController],
  providers: [PatientActivityService],
})
export class PatientActivityModule {}

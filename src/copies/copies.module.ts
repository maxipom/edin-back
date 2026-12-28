import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { AdmissionsModule } from '../admissions/admissions.module.js';
import { ClinicalRecordsModule } from '../clinical-records/clinical-records.module.js';
import { SignaturesModule } from '../signatures/signatures.module.js';
import { CopiesController } from './copies.controller.js';
import { CopiesService } from './copies.service.js';
import { CopyDocumentService } from './copy-document.service.js';
import { CopyRequestsService } from './copy-requests.service.js';

/** Copies of the clinical record: asking for one and making it. */
@Module({
  imports: [
    ActivityLogModule,
    AdmissionsModule,
    ClinicalRecordsModule,
    SignaturesModule,
  ],
  controllers: [CopiesController],
  providers: [CopyRequestsService, CopiesService, CopyDocumentService],
})
export class CopiesModule {}

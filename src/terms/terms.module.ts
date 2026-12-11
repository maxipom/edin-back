import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { TermsController } from './terms.controller.js';
import { TermsService } from './terms.service.js';

/** Terms of use and e-signature (HU-03). */
@Module({
  imports: [ActivityLogModule],
  controllers: [TermsController],
  providers: [TermsService],
  exports: [TermsService],
})
export class TermsModule {}

import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { SigningService } from './signing.service.js';

/** Electronic signature (HU-26), shared by everything that gets signed. */
@Module({
  imports: [ActivityLogModule],
  providers: [SigningService],
  exports: [SigningService],
})
export class SignaturesModule {}

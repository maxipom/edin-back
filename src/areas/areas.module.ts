import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { AreasController } from './areas.controller.js';
import { AreasService } from './areas.service.js';

/** Clinical areas (HU-13). Exports AreasService so other modules reuse the list. */
@Module({
  imports: [ActivityLogModule],
  controllers: [AreasController],
  providers: [AreasService],
  exports: [AreasService],
})
export class AreasModule {}

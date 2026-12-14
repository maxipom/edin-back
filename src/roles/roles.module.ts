import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { RolesController } from './roles.controller.js';
import { RolesService } from './roles.service.js';

/** "Roles y permisos" (HU-10 to HU-12). */
@Module({
  imports: [ActivityLogModule],
  controllers: [RolesController],
  providers: [RolesService],
  exports: [RolesService],
})
export class RolesModule {}

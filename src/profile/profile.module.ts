import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { ProfileController } from './profile.controller.js';
import { ProfileService } from './profile.service.js';

/** "Mi perfil" (HU-51, HU-55), part of "Gestión de equipo". */
@Module({
  imports: [ActivityLogModule],
  controllers: [ProfileController],
  providers: [ProfileService],
})
export class ProfileModule {}

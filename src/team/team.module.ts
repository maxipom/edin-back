import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { TeamController } from './team.controller.js';
import { TeamService } from './team.service.js';

/** Team management: members, invitations (HU-02) and, later, roles and areas. */
@Module({
  imports: [ActivityLogModule],
  controllers: [TeamController],
  providers: [TeamService],
})
export class TeamModule {}

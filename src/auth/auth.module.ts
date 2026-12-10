import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { LocalStrategy } from './local.strategy.js';
import { SessionGuard } from './session.guard.js';
import { SessionsService } from './sessions.service.js';

@Module({
  imports: [PassportModule, ActivityLogModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    SessionsService,
    LocalStrategy,
    // Registered as APP_GUARD, SessionGuard runs on EVERY endpoint of the app
    // (not just this module's). To open one up: @Public().
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
})
export class AuthModule {}

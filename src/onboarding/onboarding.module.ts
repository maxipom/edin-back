import { Module } from '@nestjs/common';
import { ActivityLogModule } from '../activity-log/activity-log.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { TermsModule } from '../terms/terms.module.js';
import { OnboardingController } from './onboarding.controller.js';
import { OnboardingService } from './onboarding.service.js';

/** First login: terms and password from the invitation link (HU-03). */
@Module({
  imports: [ActivityLogModule, AuthModule, TermsModule],
  controllers: [OnboardingController],
  providers: [OnboardingService],
})
export class OnboardingModule {}

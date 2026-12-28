import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env.js';
import { AdmissionsModule } from './admissions/admissions.module.js';
import { AreasModule } from './areas/areas.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ClinicalRecordsModule } from './clinical-records/clinical-records.module.js';
import { CopiesModule } from './copies/copies.module.js';
import { DocumentTypesModule } from './document-types/document-types.module.js';
import { HealthModule } from './health/health.module.js';
import { MailModule } from './mail/mail.module.js';
import { PatientActivityModule } from './patient-activity/patient-activity.module.js';
import { PatientRegistryModule } from './patient-registry/patient-registry.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { OnboardingModule } from './onboarding/onboarding.module.js';
import { RolesModule } from './roles/roles.module.js';
import { PasswordResetModule } from './password-reset/password-reset.module.js';
import { ProfileModule } from './profile/profile.module.js';
import { TeamModule } from './team/team.module.js';
import { TermsModule } from './terms/terms.module.js';
import { ThrottlingModule } from './throttling/throttling.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    PrismaModule,
    HealthModule,
    MailModule,
    AuthModule,
    // After AuthModule: see ThrottlingModule.
    ThrottlingModule,
    TeamModule,
    RolesModule,
    AreasModule,
    DocumentTypesModule,
    TermsModule,
    OnboardingModule,
    PasswordResetModule,
    ProfileModule,
    ClinicalRecordsModule,
    AdmissionsModule,
    CopiesModule,
    PatientRegistryModule,
    PatientActivityModule,
  ],
})
export class AppModule {}

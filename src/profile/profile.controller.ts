import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentSession } from '../auth/decorators.js';
import { originOf } from '../auth/request-origin.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  fieldValidationPipe,
  type UpdateProfileInput,
  updateProfileSchema,
} from './profile.schemas.js';
import { type Profile, ProfileService } from './profile.service.js';

/**
 * "Mi perfil" (HU-51). Everyone signed in reaches their own profile: no
 * permission needed. "Cambiar contraseña" reuses POST /password-reset/me.
 */
@Controller('profile')
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  /** GET /profile → the signed-in person's data, roles, areas and terms. */
  @Get()
  get(@CurrentSession() session: ValidSession): Promise<Profile> {
    return this.profile.get(session.user.id);
  }

  /**
   * PATCH /profile { preferredName, pronouns } → the profile (HU-55).
   * 400 → { code: "VALIDATION", fields }. No password needed (criterion 4).
   */
  @Patch()
  update(
    @Body({ schema: updateProfileSchema, pipes: [fieldValidationPipe] })
    body: UpdateProfileInput,
    @CurrentSession() session: ValidSession,
    @Req() req: Request,
  ): Promise<Profile> {
    return this.profile.update(session.user, body, originOf(req));
  }
}

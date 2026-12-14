import { Controller, Get } from '@nestjs/common';
import { CurrentSession } from '../auth/decorators.js';
import type { ValidSession } from '../auth/sessions.service.js';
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
}

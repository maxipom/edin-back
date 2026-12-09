import { UnauthorizedException } from '@nestjs/common';

/**
 * Codes the backend returns in authentication 401s. The front end picks the
 * text to show based on the code (the texts live in the HU-01 design).
 */
export type AuthErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'PASSWORD_LOCKED'
  | 'USER_DISABLED'
  | 'INVITATION_PENDING'
  | 'SESSION_EXPIRED'
  | 'UNAUTHENTICATED';

export class AuthError extends UnauthorizedException {
  constructor(readonly code: AuthErrorCode) {
    super({ statusCode: 401, code, message: code });
  }
}

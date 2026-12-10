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
  | 'UNAUTHENTICATED'
  // Google login (sent to the front end as /login?error=CODE).
  /** The Google email is not a team member's (HU-01, criterion 6). */
  | 'GOOGLE_ACCOUNT_NOT_FOUND'
  /** The person closed or cancelled the Google screen. */
  | 'GOOGLE_CANCELLED'
  /** Google answered with an error, or the `state` check failed. */
  | 'GOOGLE_FAILED'
  /** The backend has no Google client configured. */
  | 'GOOGLE_UNAVAILABLE';

export class AuthError extends UnauthorizedException {
  constructor(readonly code: AuthErrorCode) {
    super({ statusCode: 401, code, message: code });
  }
}

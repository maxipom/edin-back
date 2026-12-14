import { Injectable, OnModuleInit } from '@nestjs/common';
import * as argon2 from 'argon2';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthError, type AuthErrorCode } from './auth-error.js';
import {
  SESSION_USER_INCLUDE,
  type SessionUser,
  toSessionUser,
} from './session-user.js';
import { TermsService } from '../terms/terms.service.js';

/** Consecutive failed attempts that lock password login (HU-01, criterion 5). */
export const MAX_FAILED_ATTEMPTS = 5;

/** What we use from the Google account (comes from Google's profile). */
export interface GoogleAccount {
  email: string | undefined;
  /** Google confirmed the person owns that address. */
  emailVerified: boolean;
}

/**
 * Validates email and password (local strategy) and Google accounts (Google
 * strategy).
 *
 * Rules (HU-01):
 * - Unknown email, pending invitation or wrong password → always the same
 *   generic error, so it never reveals whether the account exists.
 * - 5 consecutive failures → password login is locked.
 * - "Disabled" is only reported if the password was correct.
 */
@Injectable()
export class AuthService implements OnModuleInit {
  /**
   * Hash of an arbitrary password. We verify against it when the email does
   * not exist, so the response takes the same time and timing doesn't leak
   * which accounts exist.
   */
  private dummyHash = '';

  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
    private readonly terms: TermsService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await argon2.hash('dummy-password-to-equalize-timing');
  }

  async validateCredentials(
    rawEmail: string,
    password: string,
    origin: RequestOrigin,
  ): Promise<SessionUser> {
    const email = normalizeEmail(rawEmail);
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: SESSION_USER_INCLUDE,
    });

    const reject = async (
      code: AuthErrorCode,
      details: string,
    ): Promise<never> => {
      await this.activityLog.record({
        actorId: user?.personId ?? null,
        action: 'login_failed',
        entity: 'User',
        entityId: user?.id,
        outcome: 'denied',
        details,
        origin,
      });
      throw new AuthError(code);
    };

    if (!user) {
      await argon2.verify(this.dummyHash, password);
      return reject(
        'INVALID_CREDENTIALS',
        `unknown email: ${maskEmail(email)}`,
      );
    }
    if (user.passwordLockedAt) {
      return reject('PASSWORD_LOCKED', 'password login locked');
    }
    if (!user.passwordHash) {
      // Pending invitation: no password yet. With email and password we answer
      // with the generic error (the specific notice is for Google login).
      await argon2.verify(this.dummyHash, password);
      return reject('INVALID_CREDENTIALS', 'invitation pending');
    }

    const correct = await argon2.verify(user.passwordHash, password);
    if (!correct) {
      const { failedAttempts } = await this.prisma.user.update({
        where: { id: user.id },
        data: { failedAttempts: { increment: 1 } },
      });
      if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
        await this.prisma.user.update({
          where: { id: user.id },
          data: { passwordLockedAt: new Date() },
        });
        return reject(
          'PASSWORD_LOCKED',
          `wrong password (attempt ${failedAttempts}); password login locked`,
        );
      }
      return reject(
        'INVALID_CREDENTIALS',
        `wrong password (attempt ${failedAttempts})`,
      );
    }

    if (user.failedAttempts > 0) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedAttempts: 0 },
      });
    }
    if (user.status === 'DISABLED') {
      return reject('USER_DISABLED', 'user disabled');
    }
    if (user.status === 'INVITATION_PENDING') {
      return reject('INVITATION_PENDING', 'invitation pending');
    }
    if (user.status !== 'ACTIVE') {
      // Fail closed for any status added later (e.g. INVITATION_CANCELLED).
      return reject('INVALID_CREDENTIALS', `status ${user.status}`);
    }

    // If a hash was created with outdated parameters, upgrade it now that we
    // have the plain-text password (argon2 recommends rehashing on login).
    if (argon2.needsRehash(user.passwordHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await argon2.hash(password) },
      });
    }
    return toSessionUser(user, (await this.terms.current())?.id ?? null);
  }

  /**
   * Validates a Google account. Called by GoogleStrategy once Google has
   * confirmed who the person is.
   *
   * Rules (HU-01):
   * - Only the email the person was invited with is accepted (criterion 3):
   *   the Google email must be a team member's login email.
   * - Unknown email → its own notice (criterion 6). Unlike password login,
   *   saying "no account" reveals nothing here: Google already proved the
   *   person owns that address.
   * - Disabled or pending invitation → their notices (criteria 7 and 8).
   * - The 5-failed-attempts lock does NOT apply: Google login stays
   *   available (criterion 5).
   */
  async validateGoogleAccount(
    account: GoogleAccount,
    origin: RequestOrigin,
  ): Promise<SessionUser> {
    const email = account.email ? normalizeEmail(account.email) : undefined;
    const user =
      email && account.emailVerified
        ? await this.prisma.user.findUnique({
            where: { email },
            include: SESSION_USER_INCLUDE,
          })
        : null;

    const reject = async (
      code: AuthErrorCode,
      details: string,
    ): Promise<never> => {
      await this.activityLog.record({
        actorId: user?.personId ?? null,
        action: 'login_failed',
        entity: 'User',
        entityId: user?.id,
        outcome: 'denied',
        details: `google: ${details}`,
        origin,
      });
      throw new AuthError(code);
    };

    if (!email) {
      return reject('GOOGLE_ACCOUNT_NOT_FOUND', 'no email in the profile');
    }
    if (!account.emailVerified) {
      // An unverified address could belong to someone else: never trust it.
      return reject(
        'GOOGLE_ACCOUNT_NOT_FOUND',
        `unverified email: ${maskEmail(email)}`,
      );
    }
    // A cancelled invitation is as if it never existed (HU-08).
    if (!user || user.status === 'INVITATION_CANCELLED') {
      return reject(
        'GOOGLE_ACCOUNT_NOT_FOUND',
        `unknown email: ${maskEmail(email)}`,
      );
    }
    if (user.status === 'DISABLED') {
      return reject('USER_DISABLED', 'user disabled');
    }
    if (user.status === 'INVITATION_PENDING') {
      return reject('INVITATION_PENDING', 'invitation pending');
    }
    if (user.status !== 'ACTIVE') {
      // Fail closed for any status added later (e.g. INVITATION_CANCELLED).
      return reject('INVALID_CREDENTIALS', `status ${user.status}`);
    }
    return toSessionUser(user, (await this.terms.current())?.id ?? null);
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * For the activity log, an email that isn't a member's is shown only in part
 * ("ma***@gmail.com"): enough to recognize a typo by someone on the team,
 * without keeping a stranger's full address (personal data, Law 25.326).
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  const local = email.slice(0, at);
  const visible = local.length > 2 ? 2 : 1;
  return `${local.slice(0, visible)}***${email.slice(at)}`;
}

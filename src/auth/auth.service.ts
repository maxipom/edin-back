import { Injectable, OnModuleInit } from '@nestjs/common';
import * as argon2 from 'argon2';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthError, type AuthErrorCode } from './auth-error.js';
import { type SessionUser, toSessionUser } from './session-user.js';

/** Consecutive failed attempts that lock password login (HU-01, criterion 5). */
export const MAX_FAILED_ATTEMPTS = 5;

/**
 * Validates email and password. Called by Passport's local strategy.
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
      include: { person: true, roles: { include: { role: true } } },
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
      return reject('INVALID_CREDENTIALS', `unknown email: ${email}`);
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

    // If a hash was created with outdated parameters, upgrade it now that we
    // have the plain-text password (argon2 recommends rehashing on login).
    if (argon2.needsRehash(user.passwordHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await argon2.hash(password) },
      });
    }
    return toSessionUser(user);
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

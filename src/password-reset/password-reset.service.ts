import {
  BadRequestException,
  GoneException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import {
  type ActivityEvent,
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { maskEmail, normalizeEmail } from '../auth/auth.service.js';
import { hashToken } from '../auth/sessions.service.js';
import type { Env } from '../config/env.js';
import type { Prisma } from '../generated/prisma/client.js';
import { MailSender } from '../mail/mail-sender.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  passwordChangedEmail,
  passwordResetEmail,
} from './password-reset-email.js';
import { shownFirstName } from '../common/person-name.js';

/** The link works for 1 hour (HU-04, criterion 6). */
export const RESET_TTL_MS = 60 * 60 * 1000;

/** A new link can be issued 60 s after the previous one (HU-04, criterion 5). */
export const RESEND_AFTER_MS = 60 * 1000;

/** Reset tokens are 32 random bytes in base64url, like invitations. */
const TOKEN_FORMAT = /^[\w-]{43}$/;

const userInclude = { person: true } as const;
type ResetWithUser = Prisma.PasswordResetGetPayload<{
  include: { user: { include: typeof userInclude } };
}>;
type UserWithPerson = Prisma.UserGetPayload<{ include: typeof userInclude }>;

/**
 * "Forgot my password" (HU-04). Follows the OWASP Forgot Password Cheat
 * Sheet: the answer never says whether an account exists, the link is a
 * random single-use token stored hashed, it expires soon, and changing the
 * password closes the sessions on other devices.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
    private readonly mail: MailSender,
    config: ConfigService<Env, true>,
  ) {
    this.frontendUrl = config.get('FRONTEND_URL', { infer: true });
  }

  /**
   * From the login screen (criteria 2 and 4). Returns right away, before
   * even looking the email up: whether it belongs to someone is never
   * revealed, not by the answer and not by how long it takes. Only active
   * accounts with a password get the email; for the rest it is only logged.
   */
  requestByEmail(rawEmail: string, origin: RequestOrigin): void {
    void this.handleRequest(normalizeEmail(rawEmail), origin).catch(
      (err: unknown) =>
        this.logError('Could not handle a password reset request', err),
    );
  }

  private async handleRequest(
    email: string,
    origin: RequestOrigin,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: userInclude,
    });
    if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
      await this.recordSafely({
        actorId: user?.personId ?? null,
        action: 'password_reset_requested',
        entity: 'User',
        entityId: user?.id,
        outcome: 'denied',
        // Unknown addresses are kept only in part (Law 25.326).
        details: user
          ? `no email sent: ${user.status === 'ACTIVE' ? 'no password' : user.status}`
          : `unknown email: ${maskEmail(email)}`,
        origin,
      });
      return;
    }
    await this.issue(user, origin);
  }

  /**
   * From the signing modal (criterion 3): the link goes to the signed-in
   * person's own email. Returns it masked for the notice. No passwordHash
   * check here: every active account has a password, Google users too,
   * because the first login (HU-03) creates it for signing (criterion 13).
   */
  async requestForUser(
    userId: string,
    origin: RequestOrigin,
  ): Promise<{ email: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: userInclude,
    });
    await this.issue(user, origin);
    return { email: maskEmail(user.email) };
  }

  /** GET /password-reset/:token → whose account it is (criterion 8). */
  async view(token: string): Promise<{ email: string }> {
    const reset = await this.find(token);
    return { email: reset.user.email };
  }

  /**
   * Saves the new password (criteria 8 and 9). The old one stops working,
   * paused login and signing are unlocked, and every open session of the
   * person is closed except the one in this browser, if it is theirs
   * (criterion 10).
   */
  async reset(
    token: string,
    password: string,
    origin: RequestOrigin,
    current: { sessionId: string; userId: string } | null,
  ): Promise<{ signedIn: boolean }> {
    const reset = await this.find(token);
    const { user } = reset;
    // Someone else's session in this browser is left alone, not kept.
    const keepSessionId =
      current?.userId === user.id ? current.sessionId : null;
    // Criterion 8: checked on the server (the front end never sees the old one).
    if (
      user.passwordHash &&
      (await argon2.verify(user.passwordHash, password))
    ) {
      throw sameAsOld();
    }
    // Hash outside the transaction: argon2 is slow on purpose.
    const passwordHash = await argon2.hash(password);

    const closedSessions = await this.prisma.$transaction(async (tx) => {
      // Lock the user row: two clicks on "Guardar contraseña" must not both
      // pass the check below.
      await tx.$queryRaw`SELECT id FROM app_user WHERE id = ${user.id}::uuid FOR UPDATE`;
      // Checked again under the lock: argon2 took a while, and in that time
      // the link may have expired or the person may have been disabled.
      const stillValid = await tx.passwordReset.count({
        where: {
          id: reset.id,
          usedAt: null,
          supersededAt: null,
          expiresAt: { gt: new Date() },
          user: { status: 'ACTIVE' },
        },
      });
      if (stillValid === 0) throw linkNoLongerWorks();

      const now = new Date();
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          failedAttempts: 0,
          passwordLockedAt: null,
          signingFailedAttempts: 0,
          signingLockedAt: null,
        },
      });
      await tx.passwordReset.update({
        where: { id: reset.id },
        data: { usedAt: now },
      });
      const { count } = await tx.session.updateMany({
        where: {
          userId: user.id,
          endedAt: null,
          ...(keepSessionId ? { id: { not: keepSessionId } } : {}),
        },
        data: { endedAt: now, endReason: 'PASSWORD_CHANGED' },
      });
      return count;
    });

    await this.recordSafely({
      actorId: user.personId,
      action: 'password_changed',
      entity: 'User',
      entityId: user.id,
      outcome: 'success',
      details: `forgot password link; ${closedSessions} other session(s) closed`,
      origin,
    });
    await this.sendSafely(
      user.id,
      passwordChangedEmail({
        to: user.email,
        firstName: firstNameOf(user),
        loginUrl: this.frontend('/login'),
        logoUrl: this.frontend('/images/logo-edin.png'),
      }),
      'password changed',
    );
    return { signedIn: keepSessionId !== null };
  }

  /**
   * Creates a new link (the previous ones stop working, criterion 5),
   * emails it and logs the result. Never throws: the person sees the same
   * "check your email" either way, and a failure stays in the log.
   */
  private async issue(
    user: UserWithPerson,
    origin: RequestOrigin,
  ): Promise<void> {
    try {
      const token = randomBytes(32).toString('base64url');
      const issued = await this.prisma.$transaction(async (tx) => {
        // Lock the user row: two requests at the same time must not both
        // supersede "the previous link" and leave two links working.
        await tx.$queryRaw`SELECT id FROM app_user WHERE id = ${user.id}::uuid FOR UPDATE`;
        // A link sent less than a minute ago stays: someone who knows the
        // address can't keep killing the link that just arrived. Matches
        // the 60 s before "Reenviar correo" turns on.
        const recent = await tx.passwordReset.count({
          where: {
            userId: user.id,
            usedAt: null,
            supersededAt: null,
            createdAt: { gt: new Date(Date.now() - RESEND_AFTER_MS) },
          },
        });
        if (recent > 0) return false;
        await tx.passwordReset.updateMany({
          where: { userId: user.id, usedAt: null, supersededAt: null },
          data: { supersededAt: new Date() },
        });
        await tx.passwordReset.create({
          data: {
            userId: user.id,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + RESET_TTL_MS),
          },
        });
        return true;
      });
      if (!issued) {
        await this.recordSafely({
          actorId: user.personId,
          action: 'password_reset_requested',
          entity: 'User',
          entityId: user.id,
          outcome: 'denied',
          details: 'no email sent: link sent less than a minute ago',
          origin,
        });
        return;
      }
      const sent = await this.sendSafely(
        user.id,
        passwordResetEmail({
          to: user.email,
          firstName: firstNameOf(user),
          link: this.frontend(`/reset-password/${token}`),
          logoUrl: this.frontend('/images/logo-edin.png'),
        }),
        'password reset',
      );
      await this.recordSafely({
        actorId: user.personId,
        action: 'password_reset_requested',
        entity: 'User',
        entityId: user.id,
        outcome: sent ? 'success' : 'failure',
        details: sent ? undefined : 'mail_failed',
        origin,
      });
    } catch (err) {
      this.logError(
        `Could not issue a password reset for user ${user.id}`,
        err,
      );
    }
  }

  /** The reset behind a link, or 410 RESET_LINK_INVALID (criterion 7). */
  private async find(token: string): Promise<ResetWithUser> {
    if (!TOKEN_FORMAT.test(token)) throw linkNoLongerWorks();
    const reset = await this.prisma.passwordReset.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { include: userInclude } },
    });
    if (
      !reset ||
      reset.usedAt ||
      reset.supersededAt ||
      reset.expiresAt <= new Date() ||
      reset.user.status !== 'ACTIVE'
    ) {
      throw linkNoLongerWorks();
    }
    return reset;
  }

  private async sendSafely(
    userId: string,
    message: Parameters<MailSender['send']>[0],
    kind: string,
  ): Promise<boolean> {
    try {
      await this.mail.send(message);
      return true;
    } catch (err) {
      this.logError(`Could not send the ${kind} email to user ${userId}`, err);
      return false;
    }
  }

  /** Best effort, like the rest of the activity log. */
  private async recordSafely(event: ActivityEvent): Promise<void> {
    try {
      await this.activityLog.record(event);
    } catch (err) {
      this.logError(
        `Could not write ${event.action} (${event.outcome}) for user ${event.entityId ?? '-'} to the activity log`,
        err,
      );
    }
  }

  /** Only the error type and code: the message can include the address. */
  private logError(what: string, err: unknown): void {
    const kind = err instanceof Error ? err.name : typeof err;
    const code =
      err instanceof Error && 'code' in err ? String(err.code) : 'none';
    this.logger.error(`${what} (${kind}, code ${code})`);
  }

  /** Absolute front-end URL. Paths are always ours. */
  private frontend(path: string): string {
    return new URL(path, this.frontendUrl).toString();
  }
}

function firstNameOf(user: UserWithPerson): string {
  return shownFirstName(user.person);
}

function linkNoLongerWorks(): GoneException {
  return new GoneException({
    statusCode: 410,
    code: 'RESET_LINK_INVALID',
    message: 'RESET_LINK_INVALID',
  });
}

/** Same shape as the validation 400s, so the form shows it under the field. */
function sameAsOld() {
  return new BadRequestException({
    statusCode: 400,
    code: 'VALIDATION',
    fields: { password: 'SAME_AS_OLD' },
  });
}

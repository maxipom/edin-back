import {
  ConflictException,
  GoneException,
  Injectable,
  Logger,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { hashToken } from '../auth/sessions.service.js';
import {
  SESSION_USER_INCLUDE,
  type SessionUser,
  toSessionUser,
} from '../auth/session-user.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { TermsService } from '../terms/terms.service.js';

/** The step the person has to do next (HU-03, criterion 11). */
export type OnboardingStep = 'terms' | 'password';

/** What the invitation link shows (GET /invitations/:token). */
export interface InvitationView {
  /** Preferred name if they have one (criterion 1). */
  firstName: string;
  email: string;
  roles: string[];
  step: OnboardingStep;
  terms: { version: string; text: string };
}

/** Invitation tokens are 32 random bytes in base64url. */
const TOKEN_FORMAT = /^[\w-]{43}$/;

type InvitationWithUser = Prisma.InvitationGetPayload<{
  include: { user: { include: typeof SESSION_USER_INCLUDE } };
}>;

/**
 * First login (HU-03). The link from the invitation email is the key: it
 * reached the person's inbox, so holding it proves who they are. It works
 * until it expires, is replaced by a resend, or the password is created.
 */
@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly terms: TermsService,
    private readonly activityLog: ActivityLogService,
  ) {}

  async view(token: string): Promise<InvitationView> {
    const invitation = await this.find(token);
    const terms = await this.currentTerms();
    const user = toSessionUser(invitation.user, terms.id);
    return {
      firstName: user.firstName,
      email: user.email,
      roles: user.roles,
      step: user.pendingTerms ? 'terms' : 'password',
      terms: { version: terms.version, text: terms.text },
    };
  }

  /** Step 1: accepts the terms. Kept even if the invitation is resent later. */
  async acceptTerms(
    token: string,
    version: string,
    origin: RequestOrigin,
  ): Promise<{ step: OnboardingStep }> {
    const { user } = await this.find(token);
    await this.terms.accept(user, version, origin);
    return { step: 'password' };
  }

  /**
   * Step 2: creates the password, activates the person and uses up the link
   * (criterion 10). Returns the user so the controller opens the session.
   */
  async createPassword(
    token: string,
    password: string,
    origin: RequestOrigin,
  ): Promise<SessionUser> {
    const invitation = await this.find(token);
    const terms = await this.currentTerms();
    if (toSessionUser(invitation.user, terms.id).pendingTerms) {
      throw new ConflictException({
        statusCode: 409,
        code: 'TERMS_STEP_MISSING',
        message: 'TERMS_STEP_MISSING',
      });
    }
    // Hash outside the transaction: argon2 is slow on purpose.
    const passwordHash = await argon2.hash(password);

    await this.prisma.$transaction(async (tx) => {
      // Lock the user row: two clicks on "Guardar e ingresar" must not both
      // pass the check below.
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM app_user WHERE id = ${invitation.userId}::uuid FOR UPDATE`;
      const stillValid = await tx.invitation.count({
        where: { id: invitation.id, usedAt: null, supersededAt: null },
      });
      if (locked?.status !== 'INVITATION_PENDING' || stillValid === 0) {
        throw linkNoLongerWorks();
      }
      await tx.user.update({
        where: { id: invitation.userId },
        data: {
          passwordHash,
          status: 'ACTIVE',
          failedAttempts: 0,
          passwordLockedAt: null,
          signingFailedAttempts: 0,
          signingLockedAt: null,
        },
      });
      await tx.invitation.update({
        where: { id: invitation.id },
        data: { usedAt: new Date() },
      });
    });

    // Best effort, like the rest of the log: the account is already active.
    await this.activityLog
      .record({
        actorId: invitation.user.personId,
        action: 'account_activated',
        entity: 'User',
        entityId: invitation.userId,
        outcome: 'success',
        details: 'first login: password created',
        origin,
      })
      .catch((err: unknown) => {
        const kind = err instanceof Error ? err.name : typeof err;
        this.logger.error(
          `Could not write account_activated for user ${invitation.userId} to the activity log (${kind})`,
        );
      });

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: invitation.userId },
      include: SESSION_USER_INCLUDE,
    });
    return toSessionUser(user, terms.id);
  }

  /** The invitation behind a link, or 410 INVITATION_INVALID (criterion 3). */
  private async find(token: string): Promise<InvitationWithUser> {
    if (!TOKEN_FORMAT.test(token)) throw linkNoLongerWorks();
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { include: SESSION_USER_INCLUDE } },
    });
    if (
      !invitation ||
      invitation.usedAt ||
      invitation.supersededAt ||
      invitation.expiresAt <= new Date() ||
      invitation.user.status !== 'INVITATION_PENDING'
    ) {
      throw linkNoLongerWorks();
    }
    return invitation;
  }

  private async currentTerms() {
    const terms = await this.terms.current();
    // The first version comes with the migration, so this means a broken database.
    if (!terms) throw new Error('No terms version published');
    return terms;
  }
}

function linkNoLongerWorks(): GoneException {
  return new GoneException({
    statusCode: 410,
    code: 'INVITATION_INVALID',
    message: 'INVITATION_INVALID',
  });
}

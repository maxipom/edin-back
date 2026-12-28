import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { maskEmail } from '../auth/auth.service.js';
import type { ValidSession } from '../auth/sessions.service.js';
import type {
  PermissionCode,
  Prisma,
  RoleKey,
  Signature,
  SignatureMethod,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Wrong passwords in a row that pause signing (HU-26, criterion 4). */
export const MAX_SIGNING_ATTEMPTS = 5;

/**
 * In what capacity they sign: decides which of their roles is printed on
 * the signature when they have several.
 */
export type SignAs = 'therapist' | 'direction' | 'copies';

const CAPACITY: Record<SignAs, { key: RoleKey; permission: PermissionCode }> = {
  therapist: { key: 'THERAPIST', permission: 'RECORDS_TREAT' },
  direction: { key: 'DIRECTION', permission: 'RECORDS_MANAGE' },
  copies: { key: 'DIRECTION', permission: 'RECORDS_COPY_ISSUE' },
};

/** What "Confirmá tu firma" shows before signing (HU-26, criteria 1 and 9). */
export interface SignerView {
  /** Legal name, without a title. */
  name: string;
  role: string | null;
  licenseNumber: string | null;
  /** Ask for the password: they came in with Google and haven't typed it. */
  passwordRequired: boolean;
  /** Signing is paused: show "Pausamos la firma" instead. */
  paused: boolean;
  /** Where the link for a new password goes, masked. */
  maskedEmail: string;
}

/** Proof that the person is who they say, from verify(). */
export interface SigningProof {
  method: SignatureMethod;
  passwordVerifiedAt: Date;
}

/**
 * Signing, whatever is signed (HU-26, criterion 12). Two steps: verify()
 * checks the password if this session needs it, and sign() writes the
 * signature inside the transaction of what is being signed.
 */
@Injectable()
export class SigningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  async signer(session: ValidSession, as: SignAs): Promise<SignerView> {
    const [identity, user] = await Promise.all([
      this.identity(this.prisma, session.user.id, as),
      this.prisma.user.findUniqueOrThrow({
        where: { id: session.user.id },
        select: {
          email: true,
          signingFailedAttempts: true,
          signingLockedAt: true,
        },
      }),
    ]);
    return {
      ...identity,
      passwordRequired: session.passwordVerifiedAt === null,
      paused: isPaused(user),
      maskedEmail: maskEmail(user.email),
    };
  }

  /**
   * Throws if they can't sign: 423 SIGNING_PAUSED, or 400 VALIDATION with
   * password REQUIRED or INCORRECT (and `attemptsLeft`). Runs before the
   * signing transaction, never inside: a wrong attempt has to stay counted
   * even though nothing gets signed.
   */
  async verify(
    session: ValidSession,
    password: string | undefined,
    origin: RequestOrigin,
  ): Promise<SigningProof> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: session.user.id },
      select: {
        id: true,
        personId: true,
        email: true,
        passwordHash: true,
        signingFailedAttempts: true,
        signingLockedAt: true,
      },
    });
    if (isPaused(user)) throw paused(user.email);
    if (session.passwordVerifiedAt) {
      return {
        method: 'SESSION',
        passwordVerifiedAt: session.passwordVerifiedAt,
      };
    }
    if (!password) throw passwordError('REQUIRED');

    // The attempt is counted before checking it, in one statement: requests
    // sent at the same time can't try more than five passwords.
    const [attempt] = await this.prisma.$queryRaw<{ n: number }[]>`
      UPDATE app_user
      SET signing_failed_attempts = signing_failed_attempts + 1
      WHERE id = ${user.id}::uuid
        AND signing_locked_at IS NULL
        AND signing_failed_attempts < ${MAX_SIGNING_ATTEMPTS}
      RETURNING signing_failed_attempts AS n`;
    if (!attempt) throw paused(user.email);

    const correct =
      user.passwordHash !== null &&
      (await argon2.verify(user.passwordHash, password));
    if (!correct) {
      const attemptsLeft = MAX_SIGNING_ATTEMPTS - attempt.n;
      const log = {
        actorId: user.personId,
        actorRole: session.user.roles.join(', ') || undefined,
        entity: 'User',
        entityId: user.id,
        outcome: 'denied',
        origin,
      } as const;
      await this.activityLog.recordBestEffort({
        ...log,
        action: 'signing_failed',
        details: `wrong password (attempt ${attempt.n})`,
      });
      if (attemptsLeft > 0) throw passwordError('INCORRECT', attemptsLeft);
      await this.prisma.user.update({
        where: { id: user.id },
        data: { signingLockedAt: new Date() },
      });
      await this.activityLog.recordBestEffort({
        ...log,
        action: 'signing_paused',
      });
      throw paused(user.email);
    }

    // From here on this session doesn't ask for it again (criterion 9).
    const passwordVerifiedAt = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { signingFailedAttempts: 0 },
      }),
      this.prisma.session.update({
        where: { id: session.sessionId },
        data: { passwordVerifiedAt },
      }),
    ]);
    return { method: 'PASSWORD', passwordVerifiedAt };
  }

  /**
   * Writes the signature. `tx` is the transaction of what is being signed,
   * and the caller logs it there too: the three are saved together or not
   * at all. Name, role and license are copied: a later change doesn't alter
   * what was signed (criterion 6). `signedAt`: only for what already prints
   * it, as the PDF of a copy (HU-29).
   */
  async sign(
    tx: Prisma.TransactionClient,
    session: ValidSession,
    as: SignAs,
    proof: SigningProof,
    contentHash: string,
    origin: RequestOrigin,
    signedAt = new Date(),
  ): Promise<Signature> {
    const { name, role, licenseNumber } = await this.identity(
      tx,
      session.user.id,
      as,
    );
    return tx.signature.create({
      data: {
        signerId: session.user.personId,
        signerName: name,
        signerRole: role,
        licenseNumber,
        method: proof.method,
        passwordVerifiedAt: proof.passwordVerifiedAt,
        // The server's clock, never the browser's.
        signedAt,
        ip: origin.ip ?? null,
        userAgent: origin.userAgent ?? null,
        contentHash,
      },
    });
  }

  /** Legal name (HU-56, criterion 5), role and license, as of right now. */
  private async identity(
    db: Pick<Prisma.TransactionClient, 'user'>,
    userId: string,
    as: SignAs,
  ): Promise<Pick<SignerView, 'name' | 'role' | 'licenseNumber'>> {
    const { key, permission } = CAPACITY[as];
    const user = await db.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        licenseNumber: true,
        person: { select: { firstName: true, lastName: true } },
        roles: {
          where: {
            role: { active: true, permissions: { some: { permission } } },
          },
          select: { role: { select: { name: true, key: true } } },
          orderBy: { role: { priority: 'asc' } },
        },
      },
    });
    const roles = user.roles.map((r) => r.role);
    return {
      name: `${user.person.firstName} ${user.person.lastName}`,
      role: (roles.find((r) => r.key === key) ?? roles[0])?.name ?? null,
      licenseNumber: user.licenseNumber,
    };
  }
}

const isPaused = (user: {
  signingFailedAttempts: number;
  signingLockedAt: Date | null;
}): boolean =>
  user.signingLockedAt !== null ||
  user.signingFailedAttempts >= MAX_SIGNING_ATTEMPTS;

/** Same shape as the validation 400s: the message goes under the field. */
const passwordError = (
  error: 'REQUIRED' | 'INCORRECT',
  attemptsLeft?: number,
) =>
  new BadRequestException({
    statusCode: 400,
    code: 'VALIDATION',
    fields: { password: error },
    ...(attemptsLeft === undefined ? {} : { attemptsLeft }),
  });

/** 423 Locked: only signing is paused, the session goes on. */
const paused = (email: string) =>
  new HttpException(
    {
      statusCode: HttpStatus.LOCKED,
      code: 'SIGNING_PAUSED',
      email: maskEmail(email),
    },
    HttpStatus.LOCKED,
  );

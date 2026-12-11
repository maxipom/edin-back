import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import {
  type ActivityEvent,
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { hashToken } from '../auth/sessions.service.js';
import type { SessionUser } from '../auth/session-user.js';
import type { Env } from '../config/env.js';
import { Prisma } from '../generated/prisma/client.js';
import { MailSender } from '../mail/mail-sender.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { invitationEmail } from './invitation-email.js';
import type { InviteMemberInput } from './team.schemas.js';

/** The invitation link works for 7 days (HU-02, criterion 10). */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60_000;

/** Status shown on the member's card. "Expired" is computed, not stored. */
export type MemberStatus =
  'ACTIVE' | 'DISABLED' | 'INVITATION_PENDING' | 'INVITATION_EXPIRED';

export interface Member {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  status: MemberStatus;
  roles: string[];
  areas: string[];
  /** Only while the invitation is pending or expired. */
  invitation: { sentAt: string; expiresAt: string } | null;
}

export interface Option {
  id: string;
  name: string;
}

const memberInclude = {
  person: true,
  roles: { include: { role: true } },
  areas: { include: { area: true } },
  // The current link: not used and not replaced by a resend.
  invitations: {
    where: { usedAt: null, supersededAt: null },
    orderBy: { createdAt: 'desc' },
    take: 1,
  },
} satisfies Prisma.UserInclude;

type MemberRow = Prisma.UserGetPayload<{ include: typeof memberInclude }>;

@Injectable()
export class TeamService {
  private readonly logger = new Logger(TeamService.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailSender,
    private readonly activityLog: ActivityLogService,
    config: ConfigService<Env, true>,
  ) {
    this.frontendUrl = config.get('FRONTEND_URL', { infer: true });
  }

  /** Roles and active areas for the invitation form. */
  async options(): Promise<{ roles: Option[]; areas: Option[] }> {
    const [roles, areas] = await Promise.all([
      this.prisma.role.findMany({
        orderBy: { priority: 'asc' },
        select: { id: true, name: true },
      }),
      this.prisma.area.findMany({
        where: { active: true },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
    ]);
    return { roles, areas };
  }

  /**
   * Everyone on the team. Minimal version for the HU-02 cards; filters,
   * search and pending items come with "Consultar equipo" (HU-05).
   */
  async members(): Promise<Member[]> {
    const rows = await this.prisma.user.findMany({
      include: memberInclude,
      orderBy: [
        { person: { lastName: 'asc' } },
        { person: { firstName: 'asc' } },
      ],
    });
    const now = new Date();
    return rows.map((row) => toMember(row, now));
  }

  /**
   * Invites a person (HU-02): creates the person and the user with
   * "Invitación pendiente", their roles and areas, and the link; then sends
   * the email. Everything in the database happens in one transaction: if
   * anything fails, nothing is saved.
   */
  async invite(
    input: InviteMemberInput,
    inviter: SessionUser,
    origin: RequestOrigin,
  ): Promise<Member> {
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, status: true },
    });
    if (existing) throw emailTaken(existing);

    const [roles, areas] = await Promise.all([
      this.prisma.role.findMany({ where: { id: { in: input.roleIds } } }),
      this.prisma.area.findMany({
        where: { id: { in: input.areaIds }, active: true },
      }),
    ]);
    if (roles.length !== new Set(input.roleIds).size) {
      throw invalidField('roleIds');
    }
    if (areas.length !== new Set(input.areaIds).size) {
      throw invalidField('areaIds');
    }

    const token = newToken();
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    let userId: string;
    try {
      ({ id: userId } = await this.prisma.user.create({
        data: {
          email: input.email,
          status: 'INVITATION_PENDING',
          person: {
            create: { firstName: input.firstName, lastName: input.lastName },
          },
          roles: { create: roles.map((r) => ({ roleId: r.id })) },
          areas: { create: areas.map((a) => ({ areaId: a.id })) },
          invitations: {
            create: {
              tokenHash: hashToken(token),
              invitedById: inviter.personId,
              expiresAt,
            },
          },
        },
        select: { id: true },
      }));
    } catch (err) {
      // Two simultaneous invitations with the same email: the unique index
      // stops the second one.
      if (isUniqueViolation(err)) {
        const user = await this.prisma.user.findUniqueOrThrow({
          where: { email: input.email },
          select: { id: true, status: true },
        });
        throw emailTaken(user);
      }
      throw err;
    }

    return this.sendInvitation(
      userId,
      { token, expiresAt },
      inviter,
      origin,
      'invitation_sent',
    );
  }

  /**
   * Resends the invitation (HU-02, criterion 11): new link, the previous one
   * stops working and the 7 days start again. On purpose, the old link is
   * superseded before sending: if the email then fails (503), the person has
   * no working link until Dirección resends, which the error message asks
   * for. Keeping both alive would break "only the latest link works".
   */
  async resend(
    userId: string,
    inviter: SessionUser,
    origin: RequestOrigin,
  ): Promise<Member> {
    const token = newToken();
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    await this.prisma.$transaction(async (tx) => {
      // Locks the user's row until the end of the transaction, and reads the
      // status only after that: with two simultaneous resends (double click,
      // two tabs) the second one waits and supersedes the first one's link,
      // and a person who just finished their first login is not re-invited.
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM app_user WHERE id = ${userId}::uuid FOR UPDATE`;
      if (!locked) {
        throw new NotFoundException({ statusCode: 404, code: 'NOT_FOUND' });
      }
      if (locked.status !== 'INVITATION_PENDING') {
        throw new ConflictException({ statusCode: 409, code: 'NOT_PENDING' });
      }
      await tx.invitation.updateMany({
        where: { userId, usedAt: null, supersededAt: null },
        data: { supersededAt: new Date() },
      });
      await tx.invitation.create({
        data: {
          userId,
          tokenHash: hashToken(token),
          invitedById: inviter.personId,
          expiresAt,
        },
      });
    });
    return this.sendInvitation(
      userId,
      { token, expiresAt },
      inviter,
      origin,
      'invitation_resent',
    );
  }

  /**
   * Sends the email with the link and records the result in the activity
   * log (success or failure). Runs after saving: if the mail server fails,
   * the invitation already exists and can be resent from its card.
   */
  private async sendInvitation(
    userId: string,
    // The token and date of THIS invitation: with simultaneous resends the
    // row read below may already show another one.
    { token, expiresAt }: { token: string; expiresAt: Date },
    inviter: SessionUser,
    origin: RequestOrigin,
    action: 'invitation_sent' | 'invitation_resent',
  ): Promise<Member> {
    const row = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: memberInclude,
    });
    const member = toMember(row, new Date());
    try {
      await this.mail.send(
        invitationEmail({
          to: member.email,
          firstName: row.person.preferredName ?? row.person.firstName,
          invitedBy: `${inviter.firstName} ${inviter.lastName}`,
          roles: member.roles,
          areas: member.areas,
          expiresAt,
          link: new URL(`/invitation/${token}`, this.frontendUrl).toString(),
          logoUrl: new URL(
            '/images/logo-edin.png',
            this.frontendUrl,
          ).toString(),
        }),
      );
    } catch (err) {
      // Only the error type: the full message can include the address.
      const kind = err instanceof Error ? err.name : typeof err;
      const code =
        err instanceof Error && 'code' in err ? String(err.code) : 'none';
      this.logger.error(
        `Could not send the invitation email to user ${userId} (${kind}, code ${code})`,
      );
      await this.recordSafely({
        actorId: inviter.personId,
        action,
        entity: 'User',
        entityId: userId,
        outcome: 'failure',
        details: 'mail_failed',
        origin,
      });
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'MAIL_FAILED',
        member,
      });
    }
    await this.recordSafely({
      actorId: inviter.personId,
      action,
      entity: 'User',
      entityId: userId,
      outcome: 'success',
      origin,
    });
    return member;
  }

  /**
   * The email already went out (or already failed): if the activity log
   * can't be written, answering an error would make Dirección resend and
   * kill the link that just arrived. It's logged loudly (ids only) instead.
   */
  private async recordSafely(event: ActivityEvent): Promise<void> {
    try {
      await this.activityLog.record(event);
    } catch (err) {
      const kind = err instanceof Error ? err.name : typeof err;
      this.logger.error(
        `Could not write ${event.action} (${event.outcome}) for user ${event.entityId ?? '-'} to the activity log (${kind})`,
      );
    }
  }
}

function toMember(row: MemberRow, now: Date): Member {
  const invitation = row.invitations[0];
  let status: MemberStatus = row.status;
  if (
    status === 'INVITATION_PENDING' &&
    invitation &&
    invitation.expiresAt <= now
  ) {
    status = 'INVITATION_EXPIRED';
  }
  return {
    userId: row.id,
    firstName: row.person.preferredName ?? row.person.firstName,
    lastName: row.person.lastName,
    email: row.email,
    status,
    roles: row.roles
      .map((ur) => ur.role)
      .sort((a, b) => a.priority - b.priority)
      .map((r) => r.name),
    areas: row.areas.map((ua) => ua.area.name).sort(),
    invitation:
      row.status === 'INVITATION_PENDING' && invitation
        ? {
            sentAt: invitation.createdAt.toISOString(),
            expiresAt: invitation.expiresAt.toISOString(),
          }
        : null,
  };
}

/** Random link token. Only its hash goes to the database. */
function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** HU-02, criterion 6. `userId` and `status` let the front end offer "Ver integrante". */
function emailTaken(user: { id: string; status: string }) {
  return new ConflictException({
    statusCode: 409,
    code: 'EMAIL_TAKEN',
    userId: user.id,
    status: user.status,
  });
}

function invalidField(field: string) {
  return new UnprocessableEntityException({
    statusCode: 422,
    code: 'VALIDATION',
    fields: { [field]: 'INVALID' },
  });
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}

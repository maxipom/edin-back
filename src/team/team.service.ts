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
import { endAccesses } from '../clinical-records/record-readers.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { invitationEmail } from './invitation-email.js';
import { AreasService, type Option } from '../areas/areas.service.js';
import {
  type Member,
  memberInclude,
  sortMembers,
  type MemberDetail,
  type MemberRow,
  TEAM_MEMBERS,
  toMember,
  toMemberDetail,
} from './member.js';
import type { InviteMemberInput, UpdateMemberInput } from './team.schemas.js';
import { shownFirstName } from '../common/person-name.js';

export type { Member, MemberDetail, Option };

/** A role in the roles field (HU-09, criterion 2): name and description. */
export interface RoleOption extends Option {
  description: string | null;
}

/** The invitation link works for 7 days (HU-02, criterion 10). */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60_000;

@Injectable()
export class TeamService {
  private readonly logger = new Logger(TeamService.name);
  private readonly frontendUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailSender,
    private readonly activityLog: ActivityLogService,
    private readonly areas: AreasService,
    config: ConfigService<Env, true>,
  ) {
    this.frontendUrl = config.get('FRONTEND_URL', { infer: true });
  }

  /**
   * Active roles and areas for the invite and edit forms. Deactivated roles
   * don't show up (HU-09, criterion 3).
   */
  async options(): Promise<{ roles: RoleOption[]; areas: Option[] }> {
    const [roles, areas] = await Promise.all([
      this.prisma.role.findMany({
        where: { active: true },
        orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, name: true, description: true },
      }),
      this.areas.active(),
    ]);
    return { roles, areas };
  }

  /**
   * Options of the "Función" filter on Equipo (HU-05, criterion 6): every
   * active role except Terapeuta, in the order of "Roles y permisos".
   * Therapists are found by "Área". It goes by the role's key and not by
   * the "records.treat" permission because Dirección has it too. Roles are
   * data, so the list comes from the database, including roles nobody has.
   */
  async functions(): Promise<string[]> {
    const roles = await this.prisma.role.findMany({
      where: {
        active: true,
        // `key` is null for the roles Dirección creates: keep those.
        OR: [{ key: null }, { key: { not: 'THERAPIST' } }],
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      select: { name: true },
    });
    return roles.map((role) => role.name);
  }

  /**
   * Everyone on the Equipo screen (HU-05): active and disabled members and
   * pending or expired invitations, already in the screen's order. Search
   * and filters happen in the front end: the center has about 15 people.
   */
  async members(): Promise<Member[]> {
    const rows = await this.prisma.user.findMany({
      where: TEAM_MEMBERS,
      include: memberInclude,
    });
    const now = new Date();
    return sortMembers(rows.map((row) => toMember(row, now)));
  }

  /**
   * The member page (HU-06). 404 for unknown ids and cancelled invitations,
   * which are no longer on the team.
   */
  async member(userId: string, viewer: SessionUser): Promise<MemberDetail> {
    const row = await this.prisma.user.findFirst({
      where: { id: userId, ...TEAM_MEMBERS },
      include: memberInclude,
    });
    if (!row) {
      throw new NotFoundException({ statusCode: 404, code: 'NOT_FOUND' });
    }
    return toMemberDetail(row, new Date(), viewer.id);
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
    // A cancelled invitation freed its email (HU-08, criterion 9): inviting
    // it again reuses that row, so nothing is ever deleted.
    if (existing && existing.status !== 'INVITATION_CANCELLED') {
      throw emailTaken(existing);
    }

    const token = newToken();
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    const invitation = {
      tokenHash: hashToken(token),
      invitedById: inviter.personId,
      expiresAt,
    };
    let userId: string;
    try {
      userId = await this.prisma.$transaction(async (tx) => {
        const { roles, areas } = await lockActiveOptions(
          tx,
          input.roleIds,
          input.areaIds,
        );
        const userId = existing
          ? await reinvite(tx, existing.id, input, roles, areas, invitation)
          : await createInvited(tx, input, roles, areas, invitation);
        // HU-09, criterion 6: role assignments go to the log, also the
        // first. Same transaction: no assignment without its record.
        await this.activityLog.record(
          {
            actorId: inviter.personId,
            action: 'member_roles_updated',
            entity: 'User',
            entityId: userId,
            outcome: 'success',
            details: JSON.stringify({
              before: { roles: [] },
              after: { roles: roles.map((r) => r.name) },
            }),
            origin,
          },
          tx,
        );
        return userId;
      });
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
   * "Deshabilitar integrante" (HU-08, criteria 1 to 5): never oneself, never
   * the last active person with Dirección. Ends their open sessions in the
   * same transaction; login, Google and password reset already reject
   * anyone not ACTIVE. Nothing is deleted.
   */
  async disable(
    userId: string,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<MemberDetail> {
    if (userId === actor.id) {
      throw new ConflictException({ statusCode: 409, code: 'SELF' });
    }
    await this.prisma.$transaction(async (tx) => {
      const row = await this.lockMember(tx, userId);
      if (row.status !== 'ACTIVE') {
        throw new ConflictException({ statusCode: 409, code: 'NOT_ACTIVE' });
      }
      await keepOneDirection(tx, row, []);
      const now = new Date();
      await tx.user.update({
        where: { id: userId },
        data: { status: 'DISABLED', disabledAt: now },
      });
      await tx.session.updateMany({
        where: { userId, endedAt: null },
        data: { endedAt: now, endReason: 'USER_DISABLED' },
      });
      // What they were let read (HU-30): enabling them doesn't bring it back.
      await endAccesses(tx, { readerId: userId }, 'USER_DISABLED', actor.id);
      await this.activityLog.record(
        {
          actorId: actor.personId,
          action: 'member_disabled',
          entity: 'User',
          entityId: userId,
          outcome: 'success',
          origin,
        },
        tx,
      );
    });
    return this.member(userId, actor);
  }

  /** "Habilitar" (HU-08, criterion 7): same roles and areas as before. */
  async enable(
    userId: string,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<MemberDetail> {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.lockMember(tx, userId);
      if (row.status !== 'DISABLED') {
        throw new ConflictException({ statusCode: 409, code: 'NOT_DISABLED' });
      }
      await tx.user.update({
        where: { id: userId },
        data: { status: 'ACTIVE', disabledAt: null },
      });
      await this.activityLog.record(
        {
          actorId: actor.personId,
          action: 'member_enabled',
          entity: 'User',
          entityId: userId,
          outcome: 'success',
          origin,
        },
        tx,
      );
    });
    return this.member(userId, actor);
  }

  /**
   * "Cancelar invitación" (HU-08, criteria 8 and 9): the link stops
   * working, the person leaves Equipo and the email is free again.
   */
  async cancelInvitation(
    userId: string,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await this.lockMember(tx, userId);
      if (row.status !== 'INVITATION_PENDING') {
        throw new ConflictException({ statusCode: 409, code: 'NOT_PENDING' });
      }
      await tx.user.update({
        where: { id: userId },
        data: { status: 'INVITATION_CANCELLED' },
      });
      await tx.invitation.updateMany({
        where: { userId, usedAt: null, supersededAt: null },
        data: { supersededAt: new Date() },
      });
      await this.activityLog.record(
        {
          actorId: actor.personId,
          action: 'invitation_cancelled',
          entity: 'User',
          entityId: userId,
          outcome: 'success',
          origin,
        },
        tx,
      );
    });
  }

  /** Locks a team member's row for the transaction. 404 if there's none. */
  private async lockMember(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<MemberRow> {
    const [locked] = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM app_user WHERE id = ${userId}::uuid FOR UPDATE`;
    if (!locked || locked.status === 'INVITATION_CANCELLED') {
      throw new NotFoundException({ statusCode: 404, code: 'NOT_FOUND' });
    }
    return tx.user.findUniqueOrThrow({
      where: { id: userId },
      include: memberInclude,
    });
  }

  /**
   * "Modificar integrante" (HU-07). Names, roles and areas always; the
   * email only while the invitation is pending or expired, and then the
   * invitation is resent to the new address (criterion 4). Runs under a
   * lock on the user's row, so two edits don't mix. Role changes apply on
   * the member's next request: sessions read permissions from the database.
   */
  async update(
    userId: string,
    input: UpdateMemberInput,
    actor: SessionUser,
    origin: RequestOrigin,
  ): Promise<{ member: MemberDetail; invitationResent: boolean }> {
    const { emailChanged } = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
          SELECT status FROM app_user WHERE id = ${userId}::uuid FOR UPDATE`;
      if (!locked || locked.status === 'INVITATION_CANCELLED') {
        throw new NotFoundException({ statusCode: 404, code: 'NOT_FOUND' });
      }
      const before = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        include: memberInclude,
      });
      const emailChanged = input.email !== before.email;
      if (emailChanged && before.status !== 'INVITATION_PENDING') {
        // Criterion 3: it's the address they log in with.
        throw invalidField('email', 'LOCKED');
      }

      const { roles, areas } = await lockActiveOptions(
        tx,
        input.roleIds,
        input.areaIds,
      );
      await keepOneDirection(tx, before, roles);

      if (emailChanged) {
        const taken = await tx.user.findUnique({
          where: { email: input.email },
          select: { id: true, status: true },
        });
        if (taken) throw emailTaken(taken);
      }
      await tx.person.update({
        where: { id: before.personId },
        data: {
          firstName: input.firstName,
          lastName: input.lastName,
          // Undefined keeps the current value (HU-55, criterion 9).
          preferredName: input.preferredName,
          pronouns: input.pronouns,
        },
      });
      await tx.user.update({
        where: { id: userId },
        data: { email: input.email },
      });
      await tx.userRole.deleteMany({
        where: { userId, roleId: { notIn: roles.map((r) => r.id) } },
      });
      await tx.userRole.createMany({
        data: roles.map((r) => ({ userId, roleId: r.id })),
        skipDuplicates: true,
      });
      await tx.userArea.deleteMany({
        where: { userId, areaId: { notIn: areas.map((a) => a.id) } },
      });
      await tx.userArea.createMany({
        data: areas.map((a) => ({ userId, areaId: a.id })),
        skipDuplicates: true,
      });
      const after = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        include: memberInclude,
      });
      // Logged in the same transaction: no change without its record.
      const changes = memberChanges(before, after);
      if (changes) {
        await this.activityLog.record(
          {
            actorId: actor.personId,
            action: 'member_updated',
            entity: 'User',
            entityId: userId,
            outcome: 'success',
            details: JSON.stringify(changes),
            origin,
          },
          tx,
        );
      }
      return { emailChanged };
    });
    if (emailChanged) await this.resend(userId, actor, origin);
    return {
      member: await this.member(userId, actor),
      invitationResent: emailChanged,
    };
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
          firstName: shownFirstName(row.person),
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

/**
 * "Tiene que haber al menos una persona con el rol Dirección" (HU-07,
 * criterion 6): an active member can't lose Dirección if nobody else
 * active has it. Locks the Dirección role row, so two people can't remove
 * it from each other at the same time.
 */
export async function keepOneDirection(
  tx: Pick<Prisma.TransactionClient, '$queryRaw' | 'user'>,
  before: MemberRow,
  roles: { key: string | null }[],
): Promise<void> {
  const had = before.roles.some(({ role }) => role.key === 'DIRECTION');
  const keeps = roles.some((r) => r.key === 'DIRECTION');
  if (!had || keeps || before.status !== 'ACTIVE') return;
  await tx.$queryRaw`SELECT id FROM role WHERE key = 'DIRECTION' FOR UPDATE`;
  const others = await tx.user.count({
    where: {
      id: { not: before.id },
      status: 'ACTIVE',
      roles: { some: { role: { key: 'DIRECTION' } } },
    },
  });
  if (others === 0) throw invalidField('roleIds', 'LAST_DIRECTION', 409);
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

function invalidField(field: string, reason = 'INVALID', status = 422) {
  const body = {
    statusCode: status,
    code: 'VALIDATION',
    fields: { [field]: reason },
  };
  return status === 409
    ? new ConflictException(body)
    : new UnprocessableEntityException(body);
}

/** What changed, for the activity log (HU-07, criterion 11). Null: nothing. */
function memberChanges(before: MemberRow, after: MemberRow) {
  const view = (row: MemberRow) => ({
    firstName: row.person.firstName,
    lastName: row.person.lastName,
    preferredName: row.person.preferredName,
    pronouns: row.person.pronouns,
    email: row.email,
    roles: row.roles.map(({ role }) => role.name).sort(),
    areas: row.areas.map(({ area }) => area.name).sort(),
  });
  const b = view(before);
  const a = view(after);
  const changed = (Object.keys(b) as (keyof typeof b)[]).filter(
    (k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]),
  );
  if (changed.length === 0) return null;
  return {
    before: Object.fromEntries(changed.map((k) => [k, b[k]])),
    after: Object.fromEntries(changed.map((k) => [k, a[k]])),
  };
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}

/**
 * Turns a cancelled invitation back into a pending one with the new data.
 * Locks the row: if two invitations race, the second finds it pending and
 * answers EMAIL_TAKEN. The person is new: preferred name and pronouns of the
 * cancelled invitation don't carry over.
 */
async function reinvite(
  tx: Prisma.TransactionClient,
  userId: string,
  input: InviteMemberInput,
  roles: { id: string }[],
  areas: { id: string }[],
  invitation: { tokenHash: string; invitedById: string; expiresAt: Date },
): Promise<string> {
  const [locked] = await tx.$queryRaw<{ status: string }[]>`
    SELECT status FROM app_user WHERE id = ${userId}::uuid FOR UPDATE`;
  if (locked?.status !== 'INVITATION_CANCELLED') {
    throw emailTaken({ id: userId, status: locked?.status ?? 'UNKNOWN' });
  }
  const user = await tx.user.update({
    where: { id: userId },
    data: {
      status: 'INVITATION_PENDING',
      person: {
        update: {
          firstName: input.firstName,
          lastName: input.lastName,
          preferredName: null,
          pronouns: null,
        },
      },
    },
  });
  // Join rows only, no clinical data: the new invitation's roles and areas
  // replace those of the cancelled one, and the activity log keeps the change.
  await tx.userRole.deleteMany({ where: { userId } });
  await tx.userRole.createMany({
    data: roles.map((r) => ({ userId, roleId: r.id })),
  });
  await tx.userArea.deleteMany({ where: { userId } });
  await tx.userArea.createMany({
    data: areas.map((a) => ({ userId, areaId: a.id })),
  });
  await tx.invitation.create({ data: { userId, ...invitation } });
  return user.id;
}

/**
 * The active roles and areas among the ids, locked FOR SHARE until the
 * transaction ends. Deactivating a role or area locks it FOR UPDATE and
 * counts its people, so the two can't interleave: either the assignment
 * waits and then finds it inactive (422), or the deactivation waits and then
 * counts this person (409).
 */
async function lockActiveOptions(
  tx: Prisma.TransactionClient,
  roleIds: string[],
  areaIds: string[],
) {
  if (roleIds.length > 0) {
    await tx.$queryRaw`
      SELECT id FROM role WHERE id = ANY(${roleIds}::uuid[]) FOR SHARE`;
  }
  if (areaIds.length > 0) {
    await tx.$queryRaw`
      SELECT id FROM area WHERE id = ANY(${areaIds}::uuid[]) FOR SHARE`;
  }
  // One query at a time: a transaction runs on a single connection.
  const roles = await tx.role.findMany({
    where: { id: { in: roleIds }, active: true },
  });
  const areas = await tx.area.findMany({
    where: { id: { in: areaIds }, active: true },
  });
  if (roles.length !== new Set(roleIds).size) throw invalidField('roleIds');
  if (areas.length !== new Set(areaIds).size) throw invalidField('areaIds');
  return { roles, areas };
}

/** A new person and user with "Invitación pendiente", roles, areas and link. */
async function createInvited(
  tx: Prisma.TransactionClient,
  input: InviteMemberInput,
  roles: { id: string }[],
  areas: { id: string }[],
  invitation: { tokenHash: string; invitedById: string; expiresAt: Date },
): Promise<string> {
  const { id } = await tx.user.create({
    data: {
      email: input.email,
      status: 'INVITATION_PENDING',
      person: {
        create: { firstName: input.firstName, lastName: input.lastName },
      },
      roles: { create: roles.map((r) => ({ roleId: r.id })) },
      areas: { create: areas.map((a) => ({ areaId: a.id })) },
      invitations: { create: invitation },
    },
    select: { id: true },
  });
  return id;
}

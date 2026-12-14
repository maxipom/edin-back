import type { Prisma } from '../generated/prisma/client.js';

/** Status shown on the member's card. "Expired" is computed, not stored. */
export type MemberStatus =
  'ACTIVE' | 'DISABLED' | 'INVITATION_PENDING' | 'INVITATION_EXPIRED';

/**
 * Something a member has pending (HU-05, criterion 3). The front end writes
 * the text ("2 evoluciones atrasadas · Legajo: 1 por vencer").
 * Nothing fills them yet: late progress notes come with "Registrar
 * evolución" and the professional file with "Consultar legajos" and "Asignar
 * documentos requeridos a un rol".
 */
export interface PendingItem {
  kind:
    'LATE_PROGRESS_NOTES' | 'FILE_EXPIRING' | 'FILE_UNSIGNED' | 'FILE_MISSING';
  count: number;
}

export interface Member {
  userId: string;
  /** The name they go by: the preferred one if they have it. */
  firstName: string;
  /** The first name as registered, so the search also finds it (HU-05, criterion 5). */
  registeredFirstName: string;
  lastName: string;
  email: string;
  status: MemberStatus;
  roles: string[];
  areas: string[];
  /**
   * Patients assigned, only for therapists. Always null for now: the count
   * is unknown until "Asignar paciente a terapeuta", and a made-up 0 would be
   * false clinical data (the front end shows "—" for therapists).
   */
  patientCount: number | null;
  pending: PendingItem[];
  /** Only while the invitation is pending or expired. */
  invitation: { sentAt: string; expiresAt: string } | null;
}

export const memberInclude = {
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

export type MemberRow = Prisma.UserGetPayload<{
  include: typeof memberInclude;
}>;

/** Users that are on the team: everyone but cancelled invitations (HU-08). */
export const TEAM_MEMBERS = {
  status: { not: 'INVITATION_CANCELLED' },
} satisfies Prisma.UserWhereInput;

export function toMember(row: MemberRow, now: Date): Member {
  const invitation = row.invitations[0];
  if (row.status === 'INVITATION_CANCELLED') {
    throw new Error('A cancelled invitation is not a team member');
  }
  let status: MemberStatus = row.status;
  if (
    status === 'INVITATION_PENDING' &&
    invitation &&
    invitation.expiresAt <= now
  ) {
    status = 'INVITATION_EXPIRED';
  }
  const roles = row.roles
    .map((ur) => ur.role)
    .sort((a, b) => a.priority - b.priority)
    .map((r) => r.name);
  return {
    userId: row.id,
    firstName: row.person.preferredName ?? row.person.firstName,
    registeredFirstName: row.person.firstName,
    lastName: row.person.lastName,
    email: row.email,
    status,
    roles,
    areas: row.areas.map((ua) => ua.area.name).sort(byName),
    patientCount: null,
    pending: [],
    invitation:
      row.status === 'INVITATION_PENDING' && invitation
        ? {
            sentAt: invitation.createdAt.toISOString(),
            expiresAt: invitation.expiresAt.toISOString(),
          }
        : null,
  };
}

const isInvitation = (m: Member) =>
  m.status === 'INVITATION_PENDING' || m.status === 'INVITATION_EXPIRED';

/** 0: has something pending · 1: the rest · 2: invitations, always last. */
function group(m: Member): number {
  if (isInvitation(m)) return 2;
  return m.pending.length > 0 ? 0 : 1;
}

/** Spanish alphabetical order, ignoring accents and case ("Ávila" next to "Avila"). */
const collator = new Intl.Collator('es', { sensitivity: 'base' });
function byName(a: string, b: string): number {
  return collator.compare(a, b);
}

/**
 * Fixed order of the Equipo screen (HU-05, criterion 13): first whoever has
 * something pending, then the rest, both by last name; pending or expired
 * invitations at the end. Returns a new array.
 */
export function sortMembers(members: readonly Member[]): Member[] {
  return [...members].sort(
    (a, b) =>
      group(a) - group(b) ||
      byName(a.lastName, b.lastName) ||
      byName(a.firstName, b.firstName) ||
      a.userId.localeCompare(b.userId),
  );
}

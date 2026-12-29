import type {
  DocumentSigner,
  DocumentType,
  Prisma,
} from '../generated/prisma/client.js';
import { shownFirstName } from '../common/person-name.js';

/** Status shown on the member's card. "Expired" is computed, not stored. */
export type MemberStatus =
  'ACTIVE' | 'DISABLED' | 'INVITATION_PENDING' | 'INVITATION_EXPIRED';

/**
 * Something a member has pending (HU-05, criterion 3). The front end writes
 * the text ("2 evoluciones atrasadas · Legajo: 1 por vencer").
 * Only FILE_MISSING exists for now: documents can't be loaded until
 * "Registrar documento", so every required document is missing. Late
 * progress notes come with "Registrar evolución".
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
  /** "Nombre elegido" (HU-55); null: they go by their first name. */
  preferredName: string | null;
  /** Shown after the name where the person is presented (HU-56, criterion 2). */
  pronouns: string | null;
  email: string;
  status: MemberStatus;
  roles: string[];
  areas: string[];
  /** Patients in treatment with them; null for who doesn't treat any. */
  patientCount: number | null;
  pending: PendingItem[];
  /** Only while the invitation is pending or expired. */
  invitation: { sentAt: string; expiresAt: string } | null;
}

export const memberInclude = {
  person: true,
  roles: {
    include: {
      role: {
        include: {
          permissions: true,
          documentTypes: { include: { documentType: true } },
        },
      },
    },
  },
  areas: { include: { area: true } },
  // Only what it takes to count patients.
  clinicalRecords: { select: { patientId: true, closedAt: true } },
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

const treatsPatients = (row: MemberRow) =>
  row.roles.some(({ role }) =>
    role.permissions.some((p) => p.permission === 'RECORDS_TREAT'),
  );

/**
 * People, not records: someone they treat in two areas counts once, and is
 * in treatment while any of the two is open (as in "Mis pacientes").
 */
function patientsOf(row: MemberRow): { inTreatment: number; closed: number } {
  const all = new Set(row.clinicalRecords.map((r) => r.patientId));
  const inTreatment = new Set(
    row.clinicalRecords.filter((r) => !r.closedAt).map((r) => r.patientId),
  );
  return {
    inTreatment: inTreatment.size,
    closed: all.size - inTreatment.size,
  };
}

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
    firstName: shownFirstName(row.person),
    registeredFirstName: row.person.firstName,
    lastName: row.person.lastName,
    preferredName: row.person.preferredName,
    pronouns: row.person.pronouns,
    email: row.email,
    status,
    roles,
    areas: row.areas.map((ua) => ua.area.name).sort(byName),
    patientCount: treatsPatients(row) ? patientsOf(row).inTreatment : null,
    pending: pendingOf(row),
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

/**
 * Documents their file must have (HU-09, criterion 5; HU-12): the sum of
 * what their roles require, each one once, in screen order.
 */
export function requiredDocuments(row: MemberRow): DocumentType[] {
  const byId = new Map<string, DocumentType>();
  for (const { role } of row.roles) {
    for (const { documentType } of role.documentTypes) {
      if (documentType.active && documentType.scope === 'PROFESSIONAL') {
        byId.set(documentType.id, documentType);
      }
    }
  }
  return [...byId.values()].sort(
    (a, b) => a.position - b.position || byName(a.name, b.name),
  );
}

/**
 * Only active members have pending items: an invitation hasn't started and
 * a disabled member can't act on them.
 */
function pendingOf(row: MemberRow): PendingItem[] {
  if (row.status !== 'ACTIVE') return [];
  const missing = requiredDocuments(row).length;
  return missing > 0 ? [{ kind: 'FILE_MISSING', count: missing }] : [];
}

/** State of a document in the file (HU-06, criterion 7). */
export type FileItemStatus =
  'UP_TO_DATE' | 'EXPIRING' | 'EXPIRED' | 'UNSIGNED' | 'MISSING';

export interface FileItem {
  documentTypeId: string;
  name: string;
  status: FileItemStatus;
  signers: DocumentSigner[];
  expires: boolean;
}

/** A row of "Pendientes" on the member page (HU-06, criterion 4). */
export interface PendingDetail {
  kind: PendingItem['kind'];
  /** The document type, for "Ver en el legajo". */
  documentTypeId: string;
  name: string;
}

/** The member page (HU-06). */
export interface MemberDetail extends Member {
  /** "Acceso deshabilitado desde el [fecha]". */
  disabledAt: string | null;
  /** The page of whoever is looking: no "Deshabilitar" (HU-08, criterion 1). */
  isSelf: boolean;
  /** Has the "Pacientes" section: a role that treats patients (HU-06, criterion 5). */
  treatsPatients: boolean;
  /** How many, never who: this page is open to people who can't see them. */
  patients: { inTreatment: number; closed: number };
  file: FileItem[];
  pendingDetails: PendingDetail[];
}

export function toMemberDetail(
  row: MemberRow,
  now: Date,
  viewerId: string,
): MemberDetail {
  const member = toMember(row, now);
  const file: FileItem[] = requiredDocuments(row).map((d) => ({
    documentTypeId: d.id,
    name: d.name,
    status: 'MISSING',
    signers: d.signers,
    expires: d.expires,
  }));
  return {
    ...member,
    disabledAt:
      row.status === 'DISABLED'
        ? (row.disabledAt?.toISOString() ?? null)
        : null,
    isSelf: row.id === viewerId,
    treatsPatients: treatsPatients(row),
    patients: patientsOf(row),
    file,
    pendingDetails:
      row.status === 'ACTIVE'
        ? file
            .filter((f) => f.status === 'MISSING')
            .map((f) => ({
              kind: 'FILE_MISSING',
              documentTypeId: f.documentTypeId,
              name: f.name,
            }))
        : [],
  };
}

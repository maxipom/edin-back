import type { PermissionCode } from '../generated/prisma/client.js';
import {
  type Member,
  type MemberRow,
  sortMembers,
  toMember,
  toMemberDetail,
} from './member.js';

type RoleSpec = {
  name: string;
  priority: number;
  documents?: string[];
  permissions?: PermissionCode[];
};

/** Document types by name, with their screen position. */
const DOC_ORDER = ['Acuerdo de trabajo', 'Título profesional', 'Matrícula'];
const docType = (name: string) => ({
  id: name,
  name,
  nameKey: name.toLowerCase(),
  isSystem: true,
  scope: 'PROFESSIONAL' as const,
  signers: [],
  expires: false,
  position: DOC_ORDER.indexOf(name) + 1,
  active: true,
  createdAt: NOW,
  updatedAt: NOW,
});

const NOW = new Date('2026-12-11T12:00:00Z');

function row(overrides: {
  status?: MemberRow['status'];
  preferredName?: string | null;
  roles?: RoleSpec[];
  areas?: string[];
  invitationExpiresAt?: Date;
  /** Patient of each clinical record, and whether it's closed. */
  records?: [patientId: string, closed: boolean][];
}): MemberRow {
  const role = (r: RoleSpec) => ({
    userId: 'u1',
    roleId: r.name,
    role: {
      id: r.name,
      name: r.name,
      nameKey: r.name.toLowerCase(),
      description: null,
      key: null,
      active: true,
      priority: r.priority,
      homePath: '/',
      createdAt: NOW,
      updatedAt: NOW,
      permissions: (r.permissions ?? []).map((permission) => ({
        roleId: r.name,
        permission,
      })),
      documentTypes: (r.documents ?? []).map((d) => ({
        roleId: r.name,
        documentTypeId: d,
        documentType: docType(d),
      })),
    },
  });
  const area = (name: string) => ({
    userId: 'u1',
    areaId: name,
    area: {
      id: name,
      name,
      nameKey: name,
      active: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
  return {
    id: 'u1',
    personId: 'p1',
    email: 'ana@edin.test',
    passwordHash: null,
    status: overrides.status ?? 'ACTIVE',
    failedAttempts: 0,
    passwordLockedAt: null,
    signingFailedAttempts: 0,
    signingLockedAt: null,
    disabledAt: null,
    licenseNumber: null,
    createdAt: NOW,
    updatedAt: NOW,
    person: {
      id: 'p1',
      firstName: 'Ana María',
      lastName: 'Gómez',
      preferredName: overrides.preferredName ?? null,
      pronouns: null,
      nationalId: null,
      birthDate: null,
      phone: null,
      email: null,
      address: null,
      city: null,
      province: null,
      createdAt: NOW,
      updatedAt: NOW,
    },
    roles: (overrides.roles ?? [{ name: 'Terapeuta', priority: 3 }]).map(role),
    areas: (overrides.areas ?? []).map(area),
    clinicalRecords: (overrides.records ?? []).map(([patientId, closed]) => ({
      patientId,
      closedAt: closed ? NOW : null,
    })),
    invitations: overrides.invitationExpiresAt
      ? [
          {
            id: 'i1',
            userId: 'u1',
            tokenHash: 'hash',
            invitedById: 'p0',
            createdAt: new Date('2026-12-01T12:00:00Z'),
            expiresAt: overrides.invitationExpiresAt,
            usedAt: null,
            supersededAt: null,
          },
        ]
      : [],
  };
}

describe('professional file (HU-06, HU-09, HU-12)', () => {
  const twoRoles = [
    {
      name: 'Terapeuta',
      priority: 3,
      documents: ['Matrícula', 'Acuerdo de trabajo'],
      permissions: ['RECORDS_TREAT' as const],
    },
    { name: 'Admisión', priority: 4, documents: ['Acuerdo de trabajo'] },
  ];

  it('adds up the documents of every role, each once, in screen order', () => {
    const detail = toMemberDetail(row({ roles: twoRoles }), NOW, 'u0');
    expect(detail.file.map((f) => f.name)).toEqual([
      'Acuerdo de trabajo',
      'Matrícula',
    ]);
    expect(detail.file.every((f) => f.status === 'MISSING')).toBe(true);
    expect(detail.treatsPatients).toBe(true);
    expect(detail.isSelf).toBe(false);
    expect(detail.pending).toEqual([{ kind: 'FILE_MISSING', count: 2 }]);
    expect(detail.pendingDetails.map((p) => p.name)).toEqual([
      'Acuerdo de trabajo',
      'Matrícula',
    ]);
  });

  it('only active members have pending items', () => {
    const disabled = toMemberDetail(
      row({ roles: twoRoles, status: 'DISABLED' }),
      NOW,
      'u1',
    );
    expect(disabled.pending).toEqual([]);
    expect(disabled.pendingDetails).toEqual([]);
    expect(disabled.file).toHaveLength(2);
    expect(disabled.isSelf).toBe(true);
  });

  it('a role without documents or patients', () => {
    const detail = toMemberDetail(
      row({ roles: [{ name: 'Secretaría', priority: 5 }] }),
      NOW,
      'u0',
    );
    expect(detail.file).toEqual([]);
    expect(detail.pending).toEqual([]);
    expect(detail.treatsPatients).toBe(false);
  });
});

describe('toMember', () => {
  it('shows the preferred name and keeps the registered one for the search', () => {
    const member = toMember(row({ preferredName: 'Anita' }), NOW);
    expect(member.firstName).toBe('Anita');
    expect(member.registeredFirstName).toBe('Ana María');
  });

  it('without a preferred name, both are the registered one', () => {
    const member = toMember(row({}), NOW);
    expect(member.firstName).toBe('Ana María');
    expect(member.registeredFirstName).toBe('Ana María');
  });

  it('orders roles by priority and areas alphabetically', () => {
    const member = toMember(
      row({
        roles: [
          { name: 'Terapeuta', priority: 3 },
          { name: 'Dirección', priority: 1 },
        ],
        areas: ['Psicopedagogía', 'Orientación familiar'],
      }),
      NOW,
    );
    expect(member.roles).toEqual(['Dirección', 'Terapeuta']);
    expect(member.areas).toEqual(['Orientación familiar', 'Psicopedagogía']);
  });

  it('counts the patients in treatment, each one once', () => {
    const therapist: RoleSpec = {
      name: 'Terapeuta',
      priority: 3,
      permissions: ['RECORDS_TREAT'],
    };
    expect(toMember(row({ roles: [therapist] }), NOW).patientCount).toBe(0);
    const busy = row({
      roles: [therapist],
      records: [
        ['lucia', false],
        ['lucia', false], // in another area
        ['marcos', false],
        ['marcos', true], // reopened in another area: still in treatment
        ['pedro', true],
      ],
    });
    expect(toMember(busy, NOW).patientCount).toBe(2);
    expect(toMemberDetail(busy, NOW, 'u2').patients).toEqual({
      inTreatment: 2,
      closed: 1,
    });
    const secretary = row({ roles: [{ name: 'Secretaría', priority: 4 }] });
    expect(toMember(secretary, NOW).patientCount).toBeNull();
  });

  it('has nothing pending yet (filled by other stories)', () => {
    expect(toMember(row({}), NOW).pending).toEqual([]);
  });

  it('a pending invitation past its date is shown as expired', () => {
    const expired = row({
      status: 'INVITATION_PENDING',
      invitationExpiresAt: new Date('2026-12-08T12:00:00Z'),
    });
    expect(toMember(expired, NOW)).toMatchObject({
      status: 'INVITATION_EXPIRED',
      invitation: { expiresAt: '2026-12-08T12:00:00.000Z' },
    });
    const pending = row({
      status: 'INVITATION_PENDING',
      invitationExpiresAt: new Date('2026-12-15T12:00:00Z'),
    });
    expect(toMember(pending, NOW).status).toBe('INVITATION_PENDING');
  });

  it('a disabled member keeps their status and has no invitation', () => {
    expect(toMember(row({ status: 'DISABLED' }), NOW)).toMatchObject({
      status: 'DISABLED',
      invitation: null,
    });
  });
});

describe('sortMembers', () => {
  let n = 0;
  const member = (lastName: string, extra: Partial<Member> = {}): Member => ({
    userId: `u${n++}`,
    firstName: 'Ana',
    registeredFirstName: 'Ana',
    lastName,
    preferredName: null,
    pronouns: null,
    email: `${lastName}@edin.test`,
    status: 'ACTIVE',
    roles: [],
    areas: [],
    patientCount: null,
    pending: [],
    invitation: null,
    ...extra,
  });
  const late: Partial<Member> = {
    pending: [{ kind: 'LATE_PROGRESS_NOTES', count: 2 }],
  };
  const lastNames = (members: Member[]) => members.map((m) => m.lastName);

  it('pending first, then the rest, both by last name; invitations last', () => {
    const sorted = sortMembers([
      member('Zárate', { status: 'INVITATION_PENDING' }),
      member('Ríos'),
      member('Paz', { ...late }),
      member('Benítez', { status: 'INVITATION_EXPIRED' }),
      member('Álvarez'),
      member('Castro', { ...late }),
      member('Medina', { status: 'DISABLED' }),
    ]);
    expect(lastNames(sorted)).toEqual([
      'Castro',
      'Paz',
      'Álvarez',
      'Medina',
      'Ríos',
      'Benítez',
      'Zárate',
    ]);
  });

  it('ignores accents and case in last names', () => {
    const sorted = sortMembers([
      member('ortiz'),
      member('Ñandú'),
      member('Nuñez'),
      member('Órdenes'),
    ]);
    expect(lastNames(sorted)).toEqual(['Nuñez', 'Ñandú', 'Órdenes', 'ortiz']);
  });

  it('same last name: by first name', () => {
    const sorted = sortMembers([
      member('Gómez', { firstName: 'Tomás' }),
      member('Gómez', { firstName: 'Ana' }),
    ]);
    expect(sorted.map((m) => m.firstName)).toEqual(['Ana', 'Tomás']);
  });

  it('does not change the original array', () => {
    const original = [member('Ríos'), member('Álvarez')];
    sortMembers(original);
    expect(lastNames(original)).toEqual(['Ríos', 'Álvarez']);
  });
});

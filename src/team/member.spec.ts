import {
  type Member,
  type MemberRow,
  sortMembers,
  toMember,
} from './member.js';

const NOW = new Date('2026-12-11T12:00:00Z');

function row(overrides: {
  status?: MemberRow['status'];
  preferredName?: string | null;
  roles?: { name: string; priority: number }[];
  areas?: string[];
  invitationExpiresAt?: Date;
}): MemberRow {
  const role = (r: { name: string; priority: number }) => ({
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
    },
  });
  const area = (name: string) => ({
    userId: 'u1',
    areaId: name,
    area: { id: name, name, active: true },
  });
  return {
    id: 'u1',
    personId: 'p1',
    email: 'ana@edin.test',
    passwordHash: null,
    status: overrides.status ?? 'ACTIVE',
    failedAttempts: 0,
    passwordLockedAt: null,
    disabledAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    person: {
      id: 'p1',
      firstName: 'Ana María',
      lastName: 'Gómez',
      preferredName: overrides.preferredName ?? null,
      createdAt: NOW,
      updatedAt: NOW,
    },
    roles: (overrides.roles ?? [{ name: 'Terapeuta', priority: 3 }]).map(role),
    areas: (overrides.areas ?? []).map(area),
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

  it('leaves the patient count unknown until patients are assigned', () => {
    expect(toMember(row({}), NOW).patientCount).toBeNull();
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

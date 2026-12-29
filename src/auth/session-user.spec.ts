import type { PermissionCode } from '../generated/prisma/client.js';
import { toSessionUser } from './session-user.js';

const base = {
  id: 'u1',
  personId: 'p1',
  email: 'a@edin.test',
  passwordHash: null,
  status: 'ACTIVE' as const,
  failedAttempts: 0,
  passwordLockedAt: null,
  signingFailedAttempts: 0,
  signingLockedAt: null,
  disabledAt: null,
  licenseNumber: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  person: {
    id: 'p1',
    firstName: 'Sofía',
    lastName: 'Medina',
    preferredName: null,
    pronouns: null,
    nationalId: null,
    birthDate: null,
    phone: null,
    email: null,
    address: null,
    city: null,
    province: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  termsAcceptances: [{ termsVersionId: 'old' }],
};

const role = (
  name: string,
  priority: number,
  homePath: string | null,
  permissions: PermissionCode[] = [],
) => ({
  userId: 'u1',
  roleId: name,
  role: {
    id: name,
    name,
    nameKey: name.toLowerCase(),
    description: null,
    key: null,
    active: true,
    priority,
    homePath,
    createdAt: new Date(),
    updatedAt: new Date(),
    permissions: permissions.map((permission) => ({
      roleId: name,
      permission,
    })),
  },
});

describe('toSessionUser', () => {
  it('with several roles, home is the one of the broadest-scope role', () => {
    const user = toSessionUser(
      {
        ...base,
        roles: [
          role('Terapeuta', 3, '/my-patients'),
          role('Dirección', 1, '/dashboard'),
        ],
      },
      null,
    );
    expect(user.homePath).toBe('/dashboard');
    expect(user.roles).toEqual(['Dirección', 'Terapeuta']);
  });

  it('skips roles without a home of their own', () => {
    const user = toSessionUser(
      {
        ...base,
        roles: [
          role('Admisión', 4, null),
          role('Terapeuta', 3, '/my-patients'),
        ],
      },
      null,
    );
    expect(user.homePath).toBe('/my-patients');
  });

  it('a role without a home of its own gets one from its permissions', () => {
    const user = toSessionUser(
      { ...base, roles: [role('Acompañante', 6, null, ['TEAM_VIEW'])] },
      null,
    );
    expect(user.homePath).toBe('/team');
    expect(user.permissions).toEqual(['team.view']);
  });

  it('Admisión, without a home of its own, starts in "Admisiones"', () => {
    const user = toSessionUser(
      {
        ...base,
        roles: [role('Admisión', 4, null, ['ADMISSIONS_REGISTER'])],
      },
      null,
    );
    expect(user.homePath).toBe('/admissions');
  });

  it('uses the preferred name when there is one', () => {
    const user = toSessionUser(
      {
        ...base,
        person: { ...base.person, preferredName: 'Sofi' },
        roles: [],
      },
      null,
    );
    expect(user.firstName).toBe('Sofi');
    expect(user.homePath).toBe('/');
  });

  it('has pending terms until the version in force is accepted', () => {
    const user = { ...base, roles: [] };
    expect(toSessionUser(user, null).pendingTerms).toBe(false);
    expect(toSessionUser(user, 'new').pendingTerms).toBe(true);
    expect(toSessionUser(user, 'old').pendingTerms).toBe(false);
  });
});

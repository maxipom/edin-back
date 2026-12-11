import { toSessionUser } from './session-user.js';

const base = {
  id: 'u1',
  personId: 'p1',
  email: 'a@edin.test',
  passwordHash: null,
  status: 'ACTIVE' as const,
  failedAttempts: 0,
  passwordLockedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  person: {
    id: 'p1',
    firstName: 'Sofía',
    lastName: 'Medina',
    preferredName: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  termsAcceptances: [{ termsVersionId: 'old' }],
};

const role = (name: string, priority: number, homePath: string) => ({
  userId: 'u1',
  roleId: name,
  role: { id: name, name, priority, homePath },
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

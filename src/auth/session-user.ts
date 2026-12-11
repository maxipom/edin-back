import type {
  Person,
  Role,
  User,
  UserRole,
} from '../generated/prisma/client.js';
import { type Permission, permissionsOf } from './permissions.js';

/** What the rest of the backend (and the front end) knows about the logged-in user. */
export interface SessionUser {
  id: string;
  personId: string;
  email: string;
  firstName: string;
  lastName: string;
  roles: string[];
  /** Sum of the permissions of all their roles (HU-01, criterion 10). */
  permissions: Permission[];
  /** Home page: the one for the role with the broadest scope (HU-01, criterion 11). */
  homePath: string;
}

type FullUser = User & {
  person: Person;
  roles: (UserRole & { role: Role })[];
};

export function toSessionUser(user: FullUser): SessionUser {
  const roles = user.roles
    .map((ur) => ur.role)
    .sort((a, b) => a.priority - b.priority);
  return {
    id: user.id,
    personId: user.personId,
    email: user.email,
    firstName: user.person.preferredName ?? user.person.firstName,
    lastName: user.person.lastName,
    roles: roles.map((r) => r.name),
    permissions: permissionsOf(roles.map((r) => r.name)),
    homePath: roles[0]?.homePath ?? '/',
  };
}

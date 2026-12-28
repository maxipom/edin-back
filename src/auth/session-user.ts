import type {
  Person,
  Role,
  RolePermission,
  User,
  UserRole,
} from '../generated/prisma/client.js';
import { type Permission, permissionsOf } from './permissions.js';
import { shownFirstName } from '../common/person-name.js';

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
  /**
   * The terms in force are not accepted yet (HU-03, criterion 12; HU-01,
   * criterion 9). Until they are, the front end shows only the terms and
   * the backend answers 403 TERMS_PENDING on everything else.
   */
  pendingTerms: boolean;
}

/** What POST /auth/login, GET /auth/me and the first login answer. */
export interface SessionResponse {
  user: SessionUser;
  /** So the front end applies the same idle timeout. */
  idleMinutes: number;
}

/** What to load with a user to build a SessionUser. */
export const SESSION_USER_INCLUDE = {
  person: true,
  roles: { include: { role: { include: { permissions: true } } } },
  termsAcceptances: { select: { termsVersionId: true } },
} as const;

type FullUser = User & {
  person: Person;
  roles: (UserRole & { role: Role & { permissions: RolePermission[] } })[];
  termsAcceptances: { termsVersionId: string }[];
};

/** currentTermsId: the version in force (null if none was published). */
export function toSessionUser(
  user: FullUser,
  currentTermsId: string | null,
): SessionUser {
  // An inactive role grants nothing, even if a row still points to it:
  // the rule fails closed.
  const roles = user.roles
    .map((ur) => ur.role)
    .filter((r) => r.active)
    .sort((a, b) => a.priority - b.priority);
  const permissions = permissionsOf(roles);
  return {
    id: user.id,
    personId: user.personId,
    email: user.email,
    // The menu shows the name they go by (HU-56, criterion 6).
    firstName: shownFirstName(user.person),
    lastName: user.person.lastName,
    roles: roles.map((r) => r.name),
    permissions,
    homePath:
      roles.find((r) => r.homePath !== null)?.homePath ??
      homeFromPermissions(permissions),
    pendingTerms:
      currentTermsId !== null &&
      !user.termsAcceptances.some((a) => a.termsVersionId === currentTermsId),
  };
}

/**
 * Home for roles without one of their own (created from "Roles y
 * permisos"): the first screen their permissions open. "/" if none.
 */
const HOME_BY_PERMISSION: [Permission, string][] = [
  ['dashboard.view', '/dashboard'],
  ['team.view', '/team'],
  ['records.treat', '/my-patients'],
  ['admissions.register', '/admissions'],
  ['roles.manage', '/roles'],
];

function homeFromPermissions(permissions: readonly Permission[]): string {
  return HOME_BY_PERMISSION.find(([p]) => permissions.includes(p))?.[1] ?? '/';
}

import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { PermissionCode, RoleKey } from '../generated/prisma/client.js';
import type { ValidSession } from './sessions.service.js';

/**
 * Permission catalog (HU-11), as the API names them. The database stores the
 * same codes (PermissionCode in schema.prisma, mapped to these strings).
 * Which role has which one is data, edited from "Roles y permisos".
 */
export const PERMISSIONS = {
  TEAM_VIEW: 'team.view',
  TEAM_MANAGE: 'team.manage',
  ROLES_MANAGE: 'roles.manage',
  RECORDS_TREAT: 'records.treat',
  RECORDS_VIEW_ALL: 'records.view_all',
  ADMISSIONS_REGISTER: 'admissions.register',
  PATIENTS_ASSIGN: 'patients.assign',
  PATIENTS_REGISTRY: 'patients.registry',
  RECORDS_MANAGE: 'records.manage',
  RECORDS_COPY_REQUEST: 'records.copy_request',
  RECORDS_COPY_ISSUE: 'records.copy_issue',
  DOCUMENTS_OWN: 'documents.own',
  DOCUMENTS_FILES: 'documents.files',
  DOCUMENTS_INSTITUTIONAL_VIEW: 'documents.institutional_view',
  DOCUMENTS_INSTITUTIONAL: 'documents.institutional',
  SUPERVISIONS_REGISTER: 'supervisions.register',
  DASHBOARD_VIEW: 'dashboard.view',
  ACTIVITY_VIEW: 'activity.view',
} as const satisfies Record<PermissionCode, string>;

/** What a user can do, e.g. "team.view". */
export type Permission = (typeof PERMISSIONS)[PermissionCode];

export const PERMISSION_CODES = Object.keys(PERMISSIONS) as PermissionCode[];

const CODE_OF = new Map(
  PERMISSION_CODES.map((code) => [PERMISSIONS[code] as string, code]),
);

/** "team.view" → TEAM_VIEW, or undefined for an unknown string. */
export function permissionCodeOf(
  permission: string,
): PermissionCode | undefined {
  return CODE_OF.get(permission);
}

/** The roles a session needs to compute permissions. */
export interface RoleWithPermissions {
  key: RoleKey | null;
  permissions: { permission: PermissionCode }[];
}

/**
 * Permissions of all the user's roles, added together and sorted (HU-01,
 * criterion 10; HU-09, criterion 4). Dirección always manages roles and
 * permissions (HU-11, criterion 5), whatever its rows say.
 */
export function permissionsOf(
  roles: readonly RoleWithPermissions[],
): Permission[] {
  const all = new Set<Permission>();
  for (const role of roles) {
    for (const { permission } of role.permissions) {
      all.add(PERMISSIONS[permission]);
    }
    if (role.key === 'DIRECTION') all.add(PERMISSIONS.ROLES_MANAGE);
  }
  return [...all].sort();
}

const REQUIRED_PERMISSION = 'requiredPermission';

/**
 * Marks an endpoint as needing a permission. Use it together with
 * `@UseGuards(PermissionGuard)` (ADR-001: permissions with guards per
 * endpoint).
 */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(REQUIRED_PERMISSION, permission);

/**
 * Runs after the global SessionGuard (controller guards always run after
 * global ones), so there is already a session in `req.session`.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Permission | undefined>(
      REQUIRED_PERMISSION,
      [ctx.getHandler(), ctx.getClass()],
    );
    // Fails closed: an endpoint behind this guard without @RequirePermission
    // is a mistake, and with health data it's safer to deny than to allow.
    if (!required) {
      throw new ForbiddenException({ statusCode: 403, code: 'FORBIDDEN' });
    }
    const req = ctx
      .switchToHttp()
      .getRequest<Request & { session?: ValidSession }>();
    if (req.session?.user.permissions.includes(required)) return true;
    throw new ForbiddenException({ statusCode: 403, code: 'FORBIDDEN' });
  }
}

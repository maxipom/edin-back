import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { ValidSession } from './sessions.service.js';

/** What a user can do. New features add their permissions here. */
export type Permission = 'team.view' | 'team.invite' | 'roles.manage';

/**
 * TEMPORARY role → permissions map, until "Manage roles" and "Assign
 * permissions to roles" (HU-10 and HU-11) move it to the database. Role
 * names are data, so they stay in Spanish.
 */
const ROLE_PERMISSIONS: Record<string, readonly Permission[]> = {
  Dirección: ['team.view', 'team.invite', 'roles.manage'],
  // Sees the team but doesn't invite (HU-05, criterion 16).
  Coordinación: ['team.view'],
};

/** Permissions of all the user's roles, added together (HU-01, criterion 10). */
export function permissionsOf(roles: readonly string[]): Permission[] {
  const all = new Set<Permission>();
  for (const role of roles) {
    for (const permission of ROLE_PERMISSIONS[role] ?? []) all.add(permission);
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

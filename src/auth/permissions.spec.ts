import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  PermissionGuard,
  type Permission,
  permissionCodeOf,
  permissionsOf,
} from './permissions.js';
import type { PermissionCode } from '../generated/prisma/client.js';

function contextWith(required: Permission | undefined, permissions: string[]) {
  const reflector = new Reflector();
  vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue(required);
  const ctx = {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({ session: { user: { permissions } } }),
    }),
  } as unknown as ExecutionContext;
  return { guard: new PermissionGuard(reflector), ctx };
}

const role = (
  key: 'DIRECTION' | 'THERAPIST' | null,
  ...permissions: PermissionCode[]
) => ({ key, permissions: permissions.map((permission) => ({ permission })) });

describe('permissionsOf', () => {
  it('adds up the permissions of every role, without repeats', () => {
    expect(
      permissionsOf([
        role(null, 'TEAM_VIEW', 'DOCUMENTS_OWN'),
        role(null, 'TEAM_MANAGE', 'TEAM_VIEW'),
      ]),
    ).toEqual(['documents.own', 'team.manage', 'team.view']);
  });

  it('Dirección always manages roles, even without the row (HU-11)', () => {
    expect(permissionsOf([role('DIRECTION')])).toEqual(['roles.manage']);
  });

  it('a role without permissions gives none', () => {
    expect(permissionsOf([role('THERAPIST')])).toEqual([]);
  });
});

describe('permissionCodeOf', () => {
  it('maps API codes back to database codes, and rejects unknown ones', () => {
    expect(permissionCodeOf('records.view_all')).toBe('RECORDS_VIEW_ALL');
    expect(permissionCodeOf('toString')).toBeUndefined();
  });
});

describe('PermissionGuard', () => {
  it('lets in whoever has the required permission', () => {
    const { guard, ctx } = contextWith('team.manage', ['team.manage']);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('answers 403 without the permission', () => {
    const { guard, ctx } = contextWith('team.manage', ['team.view']);
    expect(() => guard.canActivate(ctx)).toThrow('Forbidden');
  });

  it('fails closed when the endpoint forgot @RequirePermission', () => {
    const { guard, ctx } = contextWith(undefined, ['team.manage', 'team.view']);
    expect(() => guard.canActivate(ctx)).toThrow('Forbidden');
  });
});

import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  PermissionGuard,
  type Permission,
  permissionsOf,
} from './permissions.js';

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

describe('permissionsOf', () => {
  it('adds up the permissions of every role, without repeats', () => {
    expect(permissionsOf(['Terapeuta', 'Dirección', 'Dirección'])).toEqual([
      'roles.manage',
      'team.invite',
      'team.view',
    ]);
  });

  it('Coordinación sees the team but does not invite (HU-05)', () => {
    expect(permissionsOf(['Coordinación'])).toEqual(['team.view']);
  });

  it('a role without permissions gives none', () => {
    expect(permissionsOf(['Terapeuta'])).toEqual([]);
  });
});

describe('PermissionGuard', () => {
  it('lets in whoever has the required permission', () => {
    const { guard, ctx } = contextWith('team.invite', ['team.invite']);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('answers 403 without the permission', () => {
    const { guard, ctx } = contextWith('team.invite', ['team.view']);
    expect(() => guard.canActivate(ctx)).toThrow('Forbidden');
  });

  it('fails closed when the endpoint forgot @RequirePermission', () => {
    const { guard, ctx } = contextWith(undefined, ['team.invite', 'team.view']);
    expect(() => guard.canActivate(ctx)).toThrow('Forbidden');
  });
});

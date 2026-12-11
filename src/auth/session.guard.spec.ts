import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOWS_PENDING_TERMS, IS_PUBLIC } from './decorators.js';
import { SessionGuard } from './session.guard.js';
import type { SessionsService } from './sessions.service.js';

/** A guard whose session has `pendingTerms`, on an endpoint with `metadata`. */
function setup(pendingTerms: boolean, metadata: Record<string, boolean> = {}) {
  const reflector = new Reflector();
  vi.spyOn(reflector, 'getAllAndOverride').mockImplementation(
    (key: unknown) => metadata[key as string],
  );
  const sessions = {
    validate: vi.fn().mockResolvedValue({ user: { pendingTerms } }),
  } as unknown as SessionsService;
  const ctx = {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({
        cookies: { edin_session: 'token' },
        get: () => undefined,
      }),
    }),
  } as unknown as ExecutionContext;
  return { guard: new SessionGuard(reflector, sessions), ctx };
}

describe('SessionGuard and pending terms (HU-03, criterion 12)', () => {
  it('lets through someone who accepted the terms in force', async () => {
    const { guard, ctx } = setup(false);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('answers 403 TERMS_PENDING on other endpoints until they accept', async () => {
    const { guard, ctx } = setup(true);
    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      status: 403,
      response: { code: 'TERMS_PENDING' },
    });
  });

  it('lets them use the endpoints marked @AllowPendingTerms()', async () => {
    const { guard, ctx } = setup(true, { [ALLOWS_PENDING_TERMS]: true });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('public endpoints need no session at all', async () => {
    const { guard, ctx } = setup(true, { [IS_PUBLIC]: true });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });
});

import type { Request } from 'express';
import { CookieStateStore, OAUTH_STATE_COOKIE } from './oauth-state-store.js';

function fakeRequest(cookies: Record<string, string> = {}) {
  const res = { cookie: vi.fn(), clearCookie: vi.fn() };
  return { req: { cookies, res } as unknown as Request, res };
}

describe('CookieStateStore', () => {
  const store = new CookieStateStore(true);

  it('declares the argument counts passport-oauth2 relies on', () => {
    // passport-oauth2 decides how to call these by `fn.length`.
    expect(store.store.length).toBe(3);
    expect(store.verify.length).toBe(4);
  });

  it('stores a random state in a short-lived httpOnly cookie', () => {
    const { req, res } = fakeRequest();
    const cb = vi.fn();
    store.store(req, {} as never, cb);
    const state = cb.mock.calls[0]?.[1] as string;
    expect(state.length).toBeGreaterThanOrEqual(32);
    expect(res.cookie).toHaveBeenCalledWith(
      OAUTH_STATE_COOKIE,
      state,
      expect.objectContaining({ httpOnly: true, secure: true }),
    );
  });

  it('accepts the matching state once and always clears the cookie', () => {
    const { req, res } = fakeRequest({ [OAUTH_STATE_COOKIE]: 'abc123' });
    const cb = vi.fn();
    store.verify(req, 'abc123', {} as never, cb);
    expect(cb).toHaveBeenCalledWith(null, true, undefined);
    expect(res.clearCookie).toHaveBeenCalled();
  });

  it.each([
    ['a different state', { [OAUTH_STATE_COOKIE]: 'abc123' }, 'xyz789'],
    ['no cookie', {}, 'abc123'],
    ['no state from Google', { [OAUTH_STATE_COOKIE]: 'abc123' }, undefined],
  ])('rejects %s', (_, cookies, provided) => {
    const { req } = fakeRequest(cookies);
    const cb = vi.fn();
    store.verify(req, provided as string, {} as never, cb);
    expect(cb).toHaveBeenCalledWith(null, false, expect.anything());
  });
});

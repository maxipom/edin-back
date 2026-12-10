import type { CookieOptions, Request } from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type {
  Metadata,
  StateStore,
  StateStoreStoreCallback,
  StateStoreVerifyCallback,
} from 'passport-oauth2';

/** Cookie that holds the `state` value while the person is on Google's screen. */
export const OAUTH_STATE_COOKIE = 'edin_oauth_state';

/**
 * Protects the Google login against CSRF ("login CSRF": an attacker making
 * your browser finish a login with THEIR account).
 *
 * Before sending the browser to Google we generate a random `state`, send it
 * to Google and keep a copy in a short-lived httpOnly cookie. Google returns
 * the same `state` to the callback; if it doesn't match the cookie, the
 * login didn't start in this browser and we reject it.
 *
 * passport-oauth2 keeps `state` in express-session by default. We don't use
 * server-side sessions for this (ours are in the database), so we give it
 * this cookie-based store instead. passport-oauth2 picks how to call each
 * method by its declared argument count (`fn.length`), so the callback is
 * always the last argument: store(req, meta, cb) and
 * verify(req, state, meta, cb).
 */
export class CookieStateStore implements StateStore {
  constructor(private readonly secure: boolean) {}

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      // lax: sent on the top-level redirect back from accounts.google.com.
      sameSite: 'lax',
      secure: this.secure,
      path: '/auth/google',
      maxAge: 10 * 60_000,
    };
  }

  store(req: Request, callback: StateStoreStoreCallback): void;
  store(req: Request, meta: Metadata, callback: StateStoreStoreCallback): void;
  store(
    req: Request,
    metaOrCallback: Metadata | StateStoreStoreCallback,
    callback?: StateStoreStoreCallback,
  ): void {
    const cb = callback ?? (metaOrCallback as StateStoreStoreCallback);
    const state = randomBytes(24).toString('base64url');
    req.res?.cookie(OAUTH_STATE_COOKIE, state, this.cookieOptions());
    cb(null, state);
  }

  verify(req: Request, state: string, callback: StateStoreVerifyCallback): void;
  verify(
    req: Request,
    state: string,
    meta: Metadata,
    callback: StateStoreVerifyCallback,
  ): void;
  verify(
    req: Request,
    provided: unknown,
    metaOrCallback: Metadata | StateStoreVerifyCallback,
    callback?: StateStoreVerifyCallback,
  ): void {
    const cb = callback ?? (metaOrCallback as StateStoreVerifyCallback);
    const cookies = req.cookies as Record<string, string | undefined>;
    const expected = cookies[OAUTH_STATE_COOKIE];
    // Single use: removed whether it matches or not.
    req.res?.clearCookie(OAUTH_STATE_COOKIE, {
      ...this.cookieOptions(),
      maxAge: undefined,
    });
    const ok =
      typeof provided === 'string' &&
      expected !== undefined &&
      provided.length === expected.length &&
      timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
    if (ok) cb(null, true, undefined);
    else cb(null, false, { message: 'Invalid OAuth state' });
  }
}

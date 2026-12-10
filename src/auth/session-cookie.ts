import type { CookieOptions } from 'express';

/** Session cookie name. */
export const SESSION_COOKIE = 'edin_session';

/**
 * httpOnly: front-end JavaScript cannot read it (ADR-004).
 * sameSite lax: the browser does not send it on POST requests from other
 *   sites (CSRF protection). Front end and backend must live on the same
 *   "site" (e.g. app.edin.com.ar and api.edin.com.ar); locally both are
 *   localhost.
 * secure: HTTPS only in production.
 * No maxAge: it's a browser-session cookie and goes away when the browser
 *   closes. The real expiry is enforced by the backend (idle timeout).
 */
export function sessionCookieOptions(production: boolean): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: production,
    path: '/',
  };
}

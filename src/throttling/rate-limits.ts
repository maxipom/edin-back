import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import type { ValidSession } from '../auth/sessions.service.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Limit for every endpoint, counted per IP: far above what a person does by
 * hand, low enough to stop a script hammering the API.
 */
export const DEFAULT_LIMIT = { ttl: MINUTE, limit: 100 };

/**
 * Password login: 10 attempts per minute per IP and email. Counted per email
 * too because the whole center may come out through one IP: 15 people
 * signing in at 9 a.m. must not block each other. Adds to the lock after 5
 * wrong passwords (HU-01); the 100/min per IP limit still covers someone
 * trying many emails.
 */
export const LoginRateLimit = () =>
  Throttle({
    default: {
      ttl: MINUTE,
      limit: 10,
      getTracker: (req: Record<string, unknown>) =>
        loginTracker(req as unknown as Request),
    },
  });

function loginTracker(req: Request): string {
  const body = req.body as { email?: unknown } | undefined;
  const email =
    typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  return `${req.ip ?? 'unknown'}:${email}`;
}

/**
 * Sending invitations (new or resent): 20 per hour per signed-in person,
 * wherever they connect from. Each one sends an email, so this keeps a
 * mistake or a stolen session from flooding someone's inbox.
 */
export const InvitationRateLimit = () =>
  Throttle({
    default: {
      ttl: HOUR,
      limit: 20,
      getTracker: (req: Record<string, unknown>) =>
        sessionTracker(req as unknown as RequestWithSession),
    },
  });

type RequestWithSession = Request & { session?: ValidSession };

/** The signed-in person's id; the IP if there is no session (shouldn't happen). */
function sessionTracker(req: RequestWithSession): string {
  return req.session ? `user:${req.session.user.id}` : (req.ip ?? 'unknown');
}

/**
 * First login (HU-03): 20 requests per minute per IP across its three
 * endpoints. They are public, and creating the password runs argon2 (slow on
 * purpose), so a script must not be able to fire hashes or database lookups
 * in bulk. Counted per IP, not per link: made-up links would each get a
 * fresh counter. A person needs a handful of requests.
 */
export const OnboardingRateLimit = () =>
  Throttle({
    default: {
      ttl: MINUTE,
      limit: 20,
      // One counter for the three endpoints (by default each has its own).
      generateKey: (_ctx, tracker, name) => `onboarding:${name}:${tracker}`,
    },
  });

/**
 * "Forgot my password" requests (HU-04, criterion 5): 5 emails per hour per
 * address. Counted per address, not per IP, because what it protects is the
 * person's inbox. It counts before looking the email up, so the 429 shows up
 * the same for addresses that aren't in EDIN and reveals nothing. The
 * request from the signing modal shares the counter (keyed by the
 * signed-in person's email).
 */
export const PasswordResetRequestRateLimit = () =>
  Throttle({
    default: {
      ttl: HOUR,
      limit: 5,
      getTracker: (req: Record<string, unknown>) =>
        resetEmailTracker(req as unknown as RequestWithSession),
      generateKey: (_ctx, tracker, name) =>
        `password-reset-request:${name}:${tracker}`,
    },
  });

function resetEmailTracker(req: RequestWithSession): string {
  if (req.session) return `email:${req.session.user.email}`;
  const body = req.body as { email?: unknown } | undefined;
  const email =
    typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  // No email (malformed request): count it by IP, never in one bucket
  // shared by everybody.
  return email ? `email:${email}` : `ip:${req.ip ?? 'unknown'}`;
}

/**
 * The reset link's endpoints (HU-04): same idea and numbers as onboarding,
 * 20 per minute per IP across them, since saving the password runs argon2.
 */
export const PasswordResetLinkRateLimit = () =>
  Throttle({
    default: {
      ttl: MINUTE,
      limit: 20,
      generateKey: (_ctx, tracker, name) =>
        `password-reset-link:${name}:${tracker}`,
    },
  });

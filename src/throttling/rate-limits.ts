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
 * Saving a draft (HU-25): 60 per minute per signed-in person. It saves by
 * itself while they write, and with the usual limit per IP the whole center
 * writing at once, behind one IP, would run out.
 */
export const DraftSaveRateLimit = () =>
  Throttle({
    default: {
      ttl: MINUTE,
      limit: 60,
      getTracker: (req: Record<string, unknown>) =>
        sessionTracker(req as unknown as RequestWithSession),
    },
  });

/**
 * Signing (HU-26): 20 per minute per signed-in person. It may run argon2,
 * and five wrong passwords pause it anyway.
 */
export const SignRateLimit = () =>
  Throttle({
    default: {
      ttl: MINUTE,
      limit: 20,
      getTracker: (req: Record<string, unknown>) =>
        sessionTracker(req as unknown as RequestWithSession),
    },
  });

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
 * "Forgot my password" requests (HU-04, criterion 5): 5 per hour per IP and
 * address, like the login. Per address so the person's inbox is protected,
 * and per IP too so someone else asking for her address can't use up her
 * quota. On top of this the service sends at most one link a minute per
 * account. It counts before looking the email up, so the 429 shows up the
 * same for addresses that aren't in EDIN and reveals nothing. The request
 * from the signing modal shares the counter (keyed by the signed-in
 * person's email).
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
  const ip = req.ip ?? 'unknown';
  if (req.session) return `${ip}:email:${req.session.user.email}`;
  const body = req.body as { email?: unknown } | undefined;
  const email =
    typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  // No email (malformed request): counted by IP alone, never in one bucket
  // shared by everybody.
  return email ? `${ip}:email:${email}` : `ip:${ip}`;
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

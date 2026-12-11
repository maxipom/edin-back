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
 * First login steps (HU-03): 10 per minute per invitation link. These
 * endpoints are public and creating the password runs argon2 (slow on
 * purpose), so a script holding a valid link must not be able to fire
 * hashes in bulk. A person needs two or three tries at most.
 */
export const OnboardingRateLimit = () =>
  Throttle({
    default: {
      ttl: MINUTE,
      limit: 10,
      getTracker: (req: Record<string, unknown>) =>
        invitationTracker(req as unknown as Request),
    },
  });

function invitationTracker(req: Request): string {
  const token = req.params['token'];
  return `invitation:${typeof token === 'string' ? token : (req.ip ?? 'unknown')}`;
}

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
 * Password login: 10 attempts per minute per IP. Adds to the lock after 5
 * wrong passwords (HU-01), which protects one account; this one also covers
 * someone trying many different emails.
 */
export const LoginRateLimit = () =>
  Throttle({ default: { ttl: MINUTE, limit: 10 } });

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

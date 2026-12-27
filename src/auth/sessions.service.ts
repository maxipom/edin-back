import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { Env } from '../config/env.js';
import type { SessionEndReason } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthError } from './auth-error.js';
import {
  SESSION_USER_INCLUDE,
  type SessionUser,
  toSessionUser,
} from './session-user.js';
import { TermsService } from '../terms/terms.service.js';

/** Minimum interval between `lastActivityAt` updates (avoids one UPDATE per request). */
const ACTIVITY_REFRESH_MS = 60_000;

export interface ValidSession {
  sessionId: string;
  user: SessionUser;
  /**
   * When they typed their password in this session; null if they came in
   * with Google and haven't yet. Signing asks for it only then (HU-26,
   * criterion 9).
   */
  passwordVerifiedAt: Date | null;
}

/**
 * "Opaque" sessions: the cookie carries a random token with no data in it,
 * and the database knows who it belongs to. Unlike a JWT, logging out
 * invalidates it immediately (it is marked as ended in the database).
 */
@Injectable()
export class SessionsService {
  private readonly idleTimeoutMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
    private readonly terms: TermsService,
    config: ConfigService<Env, true>,
  ) {
    this.idleTimeoutMs =
      config.get('SESSION_IDLE_MINUTES', { infer: true }) * 60_000;
  }

  get idleMinutes(): number {
    return this.idleTimeoutMs / 60_000;
  }

  /** Opens a session and returns the token for the cookie (never stored in plain text). */
  async open(
    userId: string,
    origin: RequestOrigin,
    passwordVerified: boolean,
  ): Promise<{ token: string; sessionId: string }> {
    const token = randomBytes(32).toString('base64url');
    const session = await this.prisma.session.create({
      data: {
        userId,
        tokenHash: hashToken(token),
        ip: origin.ip ?? null,
        userAgent: origin.userAgent ?? null,
        passwordVerifiedAt: passwordVerified ? new Date() : null,
      },
    });
    return { token, sessionId: session.id };
  }

  /**
   * Opens a session for a login and records it in the activity log (both
   * login methods and the first login, HU-03). Returns the cookie token.
   */
  async start(
    user: SessionUser,
    method: 'email and password' | 'google' | 'first login',
    origin: RequestOrigin,
  ): Promise<string> {
    const { token, sessionId } = await this.open(
      user.id,
      origin,
      // In the first login they have just created it (HU-03).
      method !== 'google',
    );
    await this.activityLog.record({
      actorId: user.personId,
      action: 'login',
      entity: 'Session',
      entityId: sessionId,
      outcome: 'success',
      details: method,
      origin,
    });
    return token;
  }

  /**
   * Returns the session's user or throws AuthError. If the idle timeout has
   * passed, the session is ended and logged.
   */
  async validate(token: string, origin: RequestOrigin): Promise<ValidSession> {
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        user: { include: SESSION_USER_INCLUDE },
      },
    });
    if (!session || session.endedAt) throw new AuthError('UNAUTHENTICATED');

    const now = Date.now();
    if (now - session.lastActivityAt.getTime() > this.idleTimeoutMs) {
      await this.end(session.id, 'IDLE_TIMEOUT', origin);
      throw new AuthError('SESSION_EXPIRED');
    }
    // If the user was disabled while logged in, cut the session here.
    if (session.user.status !== 'ACTIVE') {
      await this.end(session.id, 'LOGOUT', origin);
      throw new AuthError('UNAUTHENTICATED');
    }

    if (now - session.lastActivityAt.getTime() > ACTIVITY_REFRESH_MS) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: { lastActivityAt: new Date(now) },
      });
    }
    const terms = await this.terms.current();
    return {
      sessionId: session.id,
      user: toSessionUser(session.user, terms?.id ?? null),
      passwordVerifiedAt: session.passwordVerifiedAt,
    };
  }

  /** Ends the session (if still open) and records it in the activity log. */
  async end(
    sessionId: string,
    reason: SessionEndReason,
    origin: RequestOrigin,
  ): Promise<void> {
    // updateMany with endedAt: null makes two simultaneous logouts record a
    // single event.
    const { count } = await this.prisma.session.updateMany({
      where: { id: sessionId, endedAt: null },
      data: { endedAt: new Date(), endReason: reason },
    });
    if (count === 0) return;

    const session = await this.prisma.session.findUniqueOrThrow({
      where: { id: sessionId },
      include: { user: true },
    });
    await this.activityLog.record({
      actorId: session.user.personId,
      action: 'logout',
      entity: 'Session',
      entityId: sessionId,
      outcome: 'success',
      details: reason === 'IDLE_TIMEOUT' ? 'idle timeout' : undefined,
      origin,
    });
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

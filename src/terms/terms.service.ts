import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { termsPdf } from './terms-pdf.js';

export interface CurrentTerms {
  id: string;
  version: string;
  text: string;
}

/**
 * The version in force is cached this long per instance: it's read on every
 * request (SessionGuard) and only changes with a migration, which comes with
 * a deploy that restarts the instances (and empties the cache). If a version
 * is ever published without a restart, each instance picks it up within this
 * window; until then, it keeps the previous one in force.
 */
const CACHE_MS = 60_000;

/** The heading of every version (HU-52, criterion 2). */
export const TERMS_TITLE = 'Términos de uso y firma electrónica';

/** The center works in Argentina: times use its time zone. */
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

/** A version the person accepted, newest first (HU-52). */
export interface AcceptedTerms {
  version: string;
  title: string;
  text: string;
  acceptedAt: string;
}

/** "Aceptaste esta versión el 10/03/2026 a las 14:32." */
export function acceptedLine(at: Date): string {
  const parts = new Intl.DateTimeFormat('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: TIME_ZONE,
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `Aceptaste esta versión el ${part('day')}/${part('month')}/${part('year')} a las ${part('hour')}:${part('minute')}.`;
}

/**
 * Terms of use and e-signature (HU-03). The version in force is the newest
 * published row of terms_version; each person accepts it once
 * (terms_acceptance, append-only).
 */
@Injectable()
export class TermsService {
  private cached: { terms: CurrentTerms | null; at: number } | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /** The version in force, or null if none was published (then nothing is pending). */
  async current(): Promise<CurrentTerms | null> {
    if (this.cached && Date.now() - this.cached.at < CACHE_MS) {
      return this.cached.terms;
    }
    const terms = await this.prisma.termsVersion.findFirst({
      // A version with a future date is scheduled, not in force yet.
      where: { publishedAt: { lte: new Date() } },
      orderBy: { publishedAt: 'desc' },
      select: { id: true, version: true, text: true },
    });
    this.cached = { terms, at: Date.now() };
    return terms;
  }

  /**
   * Records that the person accepted `version` (criterion 5: version, date and
   * time, IP and device). `version` is the one the front end showed: if the
   * text changed in the meantime, 409 TERMS_OUTDATED, so nobody accepts a
   * text they didn't read. Accepting twice is harmless.
   *
   * Unlike other actions, a failed log here fails the request: accepting
   * the terms is a signature (ADR-004), so it must end up logged.
   */
  async accept(
    user: { id: string; personId: string },
    version: string,
    origin: RequestOrigin,
  ): Promise<void> {
    const terms = await this.current();
    if (!terms || terms.version !== version) {
      throw new ConflictException({
        statusCode: 409,
        code: 'TERMS_OUTDATED',
        message: 'TERMS_OUTDATED',
      });
    }
    const { count } = await this.prisma.termsAcceptance.createMany({
      data: {
        userId: user.id,
        termsVersionId: terms.id,
        ip: origin.ip ?? null,
        userAgent: origin.userAgent ?? null,
      },
      skipDuplicates: true,
    });
    // Already accepted: log it only if that log is missing. The acceptance is
    // saved before the log, so if logging failed (500), the retry fills the
    // gap instead of leaving a signature without its log entry.
    if (count === 0) {
      const logged = await this.prisma.activityLog.count({
        where: {
          actorId: user.personId,
          action: 'terms_accepted',
          entityId: terms.id,
        },
      });
      if (logged > 0) return;
    }
    await this.activityLog.record({
      actorId: user.personId,
      action: 'terms_accepted',
      entity: 'TermsVersion',
      entityId: terms.id,
      outcome: 'success',
      details: `version ${terms.version}`,
      origin,
    });
  }

  /** "Mi perfil / Términos y condiciones" (HU-52, criteria 2 to 4). */
  async accepted(userId: string): Promise<AcceptedTerms[]> {
    const rows = await this.prisma.termsAcceptance.findMany({
      where: { userId },
      orderBy: { acceptedAt: 'desc' },
      include: { termsVersion: true },
    });
    return rows.map((r) => ({
      version: r.termsVersion.version,
      title: TERMS_TITLE,
      text: r.termsVersion.text,
      acceptedAt: r.acceptedAt.toISOString(),
    }));
  }

  /**
   * "Descargar PDF" (criteria 5 and 7): only a version the person accepted.
   * The download is logged.
   */
  async pdf(
    user: { id: string; personId: string },
    version: string,
    origin: RequestOrigin,
  ): Promise<Buffer> {
    const acceptance = await this.prisma.termsAcceptance.findFirst({
      where: { userId: user.id, termsVersion: { version } },
      include: {
        termsVersion: true,
        user: { include: { person: true } },
      },
    });
    if (!acceptance) {
      throw new NotFoundException({ statusCode: 404, code: 'NOT_FOUND' });
    }
    const { person } = acceptance.user;
    const file = termsPdf({
      title: TERMS_TITLE,
      version,
      personName: `${person.firstName} ${person.lastName}`,
      acceptedLine: acceptedLine(acceptance.acceptedAt),
      text: acceptance.termsVersion.text,
    });
    await this.activityLog.record({
      actorId: user.personId,
      action: 'terms_downloaded',
      entity: 'TermsVersion',
      entityId: acceptance.termsVersionId,
      outcome: 'success',
      details: `version ${version}`,
      origin,
    });
    return file;
  }
}

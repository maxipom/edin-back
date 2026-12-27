import { Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import { shownFirstName } from '../common/person-name.js';
import { PERMISSIONS } from '../auth/permissions.js';
import type {
  DiagnosisStatus,
  Prisma,
  SessionModality,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  actorOf,
  notFound,
  readableRecords,
  recordForbidden,
  recordScopeOf,
} from './clinical-access.js';
import { centerDay, isoDay } from './clinical-dates.js';
import { shownName } from './clinical-names.js';
import { type EvolutionPeriod, periodRange } from './evolution-period.js';

/** Evolutions per load (HU-24, criterion 7). */
export const EVOLUTIONS_PAGE_SIZE = 10;

/** Who signed and when: "Firmada por [signerName] · MN [licenseNumber] · [signedAt]". */
export interface SignatureView {
  signerName: string;
  licenseNumber: string | null;
  signedAt: string;
}

export interface ClarificationNoteView extends SignatureView {
  id: string;
  text: string;
}

/** A signed evolution (HU-24, criteria 5 and 6). */
export interface EvolutionView extends SignatureView {
  id: string;
  sessionDate: string;
  modality: SessionModality;
  /** Only the sections with text (criterion 5). */
  sections: { title: string; text: string }[];
  /** Oldest first (criterion 5). */
  notes: ClarificationNoteView[];
}

export interface EvolutionsPage {
  evolutions: EvolutionView[];
  /** Show "Ver más evoluciones" (criterion 7). */
  hasMore: boolean;
}

/** GET /clinical-records/:id (HU-24). */
export interface ClinicalRecordPage extends EvolutionsPage {
  id: string;
  patient: { id: string; firstName: string; lastName: string };
  area: string;
  therapistName: string;
  openedAt: string;
  closedAt: string | null;
  /** Signed evolutions only. */
  evolutionCount: number;
  /** Years with signed evolutions, newest first: the "Período" options (criterion 4). */
  evolutionYears: number[];
  /** The one in force. */
  diagnosis: { status: DiagnosisStatus; text: string } | null;
  /**
   * The viewer is the treating therapist: sees "+ Nueva evolución" and
   * "Solicitar copia" (criterion 3), and the breadcrumb starts at "Mis
   * pacientes".
   */
  isTreatingTherapist: boolean;
  /**
   * "+ Agregar nota aclaratoria" (HU-27, criteria 1 and 11): the treating
   * therapist while the record is open; once closed, only Dirección.
   */
  canAddNote: boolean;
  /** "Registro de actividad" (HU-32). */
  canViewActivity: boolean;
}

const signatureSelect = {
  signerName: true,
  licenseNumber: true,
  signedAt: true,
} satisfies Prisma.SignatureSelect;

const evolutionInclude = {
  signature: { select: signatureSelect },
  sections: { orderBy: { position: 'asc' } },
  notes: {
    orderBy: { createdAt: 'asc' },
    include: { signature: { select: signatureSelect } },
  },
} satisfies Prisma.EvolutionInclude;

type EvolutionRow = Prisma.EvolutionGetPayload<{
  include: typeof evolutionInclude;
}>;

function toSignatureView(s: {
  signerName: string;
  licenseNumber: string | null;
  signedAt: Date;
}): SignatureView {
  return {
    signerName: s.signerName,
    licenseNumber: s.licenseNumber,
    signedAt: s.signedAt.toISOString(),
  };
}

function toEvolutionView(e: EvolutionRow): EvolutionView {
  // Only signed evolutions are queried, so the signature is there.
  const signature = e.signature!;
  return {
    id: e.id,
    sessionDate: isoDay(e.sessionDate),
    modality: e.modality,
    sections: e.sections
      .filter((s) => s.text.trim() !== '')
      .map((s) => ({ title: s.title, text: s.text })),
    notes: e.notes.map((n) => ({
      id: n.id,
      text: n.text,
      ...toSignatureView(n.signature),
    })),
    ...toSignatureView(signature),
  };
}

/** What the activity log calls each way of reading a record. */
type ReadAction =
  'clinical_record_viewed' | 'clinical_record_evolutions_viewed';

@Injectable()
export class ClinicalRecordsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /**
   * Opens a clinical record (HU-24): header and the first evolutions. Every
   * opening, allowed or not, goes to the activity log (criterion 10).
   */
  async open(
    id: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<ClinicalRecordPage> {
    const readable = readableRecords(user);
    const r =
      readable &&
      (await this.prisma.clinicalRecord.findFirst({
        where: { id, ...readable },
        include: {
          patient: { select: { id: true, person: true } },
          area: { select: { name: true } },
          therapist: { select: { person: true } },
          diagnoses: {
            orderBy: { recordedAt: 'desc' },
            take: 1,
            select: { status: true, text: true },
          },
          _count: {
            select: { evolutions: { where: { signatureId: { not: null } } } },
          },
        },
      }));
    if (!r) throw await this.deny('clinical_record_viewed', id, user, origin);
    await this.logRead('clinical_record_viewed', r, user, origin);
    const [page, evolutionYears] = await Promise.all([
      this.evolutionsPage(r.id, {}),
      this.evolutionYears(r.id),
    ]);
    const treating = r.therapistId === user.id;
    const can = (p: SessionUser['permissions'][number]) =>
      user.permissions.includes(p);
    return {
      id: r.id,
      patient: {
        id: r.patient.id,
        firstName: shownFirstName(r.patient.person),
        lastName: r.patient.person.lastName,
      },
      area: r.area.name,
      therapistName: shownName(r.therapist.person),
      openedAt: isoDay(r.openedAt),
      closedAt: r.closedAt ? centerDay(r.closedAt) : null,
      evolutionCount: r._count.evolutions,
      evolutionYears,
      diagnosis: r.diagnoses[0] ?? null,
      isTreatingTherapist: treating,
      canAddNote: r.closedAt ? can(PERMISSIONS.RECORDS_MANAGE) : treating,
      canViewActivity: can(PERMISSIONS.ACTIVITY_VIEW),
      ...page,
    };
  }

  /**
   * Evolutions of a record already open: "Ver más evoluciones" (HU-24,
   * criterion 7) and the "Período" filter (criterion 4). It has clinical
   * texts and can be called without open(), so it's logged too, with an
   * action of its own to tell it from an opening.
   */
  async evolutions(
    id: string,
    query: { after?: string | undefined; period?: EvolutionPeriod | undefined },
    user: SessionUser,
    origin: RequestOrigin,
    now = new Date(),
  ): Promise<EvolutionsPage> {
    const readable = readableRecords(user);
    const record =
      readable &&
      (await this.prisma.clinicalRecord.findFirst({
        where: { id, ...readable },
        select: { id: true, patientId: true },
      }));
    if (!record) {
      throw await this.deny(
        'clinical_record_evolutions_viewed',
        id,
        user,
        origin,
      );
    }
    if (query.after) {
      const cursor = await this.prisma.evolution.findFirst({
        where: {
          id: query.after,
          clinicalRecordId: id,
          signatureId: { not: null },
        },
        select: { id: true },
      });
      if (!cursor) throw notFound();
    }
    await this.logRead(
      'clinical_record_evolutions_viewed',
      record,
      user,
      origin,
    );
    return this.evolutionsPage(id, query, now);
  }

  /**
   * Logs a denied try and gives the error to throw. The answer is the same
   * for a record of someone else and one that doesn't exist, unless the
   * viewer can see every record anyway.
   */
  private async deny(
    action: ReadAction,
    id: string,
    user: SessionUser,
    origin: RequestOrigin,
  ) {
    // Only the ids, for the activity log.
    const record = await this.prisma.clinicalRecord.findUnique({
      where: { id },
      select: { id: true, patientId: true },
    });
    await this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action,
      entity: 'clinical_record',
      entityId: record?.id,
      patientId: record?.patientId,
      clinicalRecordId: record?.id,
      outcome: 'denied',
    });
    return recordScopeOf(user) === 'all' ? notFound() : recordForbidden();
  }

  private logRead(
    action: ReadAction,
    record: { id: string; patientId: string },
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    return this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action,
      entity: 'clinical_record',
      entityId: record.id,
      patientId: record.patientId,
      clinicalRecordId: record.id,
      outcome: 'success',
    });
  }

  private async evolutionYears(clinicalRecordId: string): Promise<number[]> {
    const rows = await this.prisma.$queryRaw<{ year: number }[]>`
      SELECT DISTINCT EXTRACT(YEAR FROM "session_date")::int AS "year"
      FROM "evolution"
      WHERE "clinical_record_id" = ${clinicalRecordId}::uuid
        AND "signature_id" IS NOT NULL
      ORDER BY "year" DESC`;
    return rows.map((r) => r.year);
  }

  /** Signed evolutions, newest first, after the `after` evolution if given. */
  private async evolutionsPage(
    clinicalRecordId: string,
    query: { after?: string | undefined; period?: EvolutionPeriod | undefined },
    now = new Date(),
  ): Promise<EvolutionsPage> {
    const range =
      query.period === undefined
        ? null
        : periodRange(query.period, centerDay(now));
    const rows = await this.prisma.evolution.findMany({
      where: {
        clinicalRecordId,
        signatureId: { not: null },
        ...(range
          ? {
              sessionDate: {
                gte: new Date(range.from),
                ...(range.to ? { lte: new Date(range.to) } : {}),
              },
            }
          : {}),
      },
      // id breaks ties so the cursor is stable (two sessions the same day).
      orderBy: [{ sessionDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      ...(query.after ? { cursor: { id: query.after }, skip: 1 } : {}),
      // One more than shown tells whether there are more.
      take: EVOLUTIONS_PAGE_SIZE + 1,
      include: evolutionInclude,
    });
    return {
      evolutions: rows.slice(0, EVOLUTIONS_PAGE_SIZE).map(toEvolutionView),
      hasMore: rows.length > EVOLUTIONS_PAGE_SIZE,
    };
  }
}

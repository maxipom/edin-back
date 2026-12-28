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
  EvolutionFormat,
  Prisma,
  SessionModality,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  accessExpired,
  actorOf,
  canRead,
  manages,
  notFound,
  recordForbidden,
  recordScopeOf,
  treats,
  viewsActivity,
} from './clinical-access.js';
import { centerDay, isoDay } from './clinical-dates.js';
import { shownName } from './clinical-names.js';
import { DraftsService } from './drafts.service.js';
import { type EvolutionPeriod, periodRange } from './evolution-period.js';
import { ReadAccessService, type ReaderItem } from './read-access.service.js';
import {
  issuesCopies,
  type OwnCopyRequest,
  ownCopyRequest,
  type PendingCopy,
  pendingCopyOf,
} from '../copies/copy-request.js';
import { notEnded, openableRecords } from './record-readers.js';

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
  /**
   * Set when it isn't the evolution's: Dirección clarifying on a closed
   * record, "Firmada por … · Dirección · …" (HU-27, criterion 11).
   */
  signerRole: string | null;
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

/** Why, who and when it was closed (HU-23, criterion 7). */
export interface ClosureView {
  reason: string;
  closedByName: string;
  closedAt: string;
}

/** One of "Ver cierres anteriores" (HU-59, criterion 5). */
export interface PastClosureView extends ClosureView {
  reopenedByName: string;
  reopenedAt: string;
}

/** GET /clinical-records/:id (HU-24). */
export interface ClinicalRecordPage extends EvolutionsPage {
  id: string;
  patient: { id: string; firstName: string; lastName: string };
  area: string;
  therapistName: string;
  openedAt: string;
  closedAt: string | null;
  /** The closure in force; null while it's open. */
  closure: ClosureView | null;
  /** The ones that ended in a reopening, newest first. */
  pastClosures: PastClosureView[];
  /** "Reabierta el [fecha]": the last time, while it's open (HU-59). */
  reopenedAt: string | null;
  /** Signed evolutions only. */
  evolutionCount: number;
  /** Years with signed evolutions, newest first: the "Período" options (criterion 4). */
  evolutionYears: number[];
  /** The one in force. */
  diagnosis: { status: DiagnosisStatus; text: string } | null;
  /** "Ver historial" with more than one (HU-60, criterion 4). */
  diagnosisCount: number;
  /** "+ Registrar diagnóstico" / "Actualizar" (HU-60, criterion 1). */
  canRecordDiagnosis: boolean;
  /**
   * The viewer is the treating therapist: sees "+ Nueva evolución" and
   * "Solicitar copia" (criterion 3), and the breadcrumb starts at "Mis
   * pacientes".
   */
  isTreatingTherapist: boolean;
  /**
   * The viewer's evolution without signing (HU-25, criterion 3). Only for
   * the treating therapist: nobody else learns there is one (HU-24,
   * criterion 4).
   */
  draft: { id: string; sessionDate: string } | null;
  /** Format proposed for a new evolution; null if they can't write one. */
  suggestedFormat: EvolutionFormat | null;
  /**
   * "+ Agregar nota aclaratoria" (HU-27, criteria 1 and 11): the treating
   * therapist while the record is open; once closed, only Dirección.
   */
  canAddNote: boolean;
  /** "Más acciones › Cerrar tratamiento" (HU-23, criterion 1). */
  canClose: boolean;
  /** "Reabrir tratamiento" (HU-59, criterion 1). */
  canReopen: boolean;
  /**
   * Set when they only read it, because Dirección let them: "Podés leerla
   * hasta el [fecha]" (HU-30, criterion 5). Why it was closed isn't told:
   * that's for Dirección and the treating therapist (HU-23).
   */
  readableUntil: string | null;
  /** "Dar acceso a otro terapeuta" (HU-30, criterion 1). */
  canGrantAccess: boolean;
  /** Who else can read it now; empty for everyone but Dirección. */
  readers: ReaderItem[];
  /** "Solicitar copia" (HU-28): the treating therapist. */
  canRequestCopy: boolean;
  /** "Copia solicitada el [fecha]": the one the viewer sent from here. */
  copyRequest: OwnCopyRequest | null;
  /** "Exportar historia clínica" (HU-29): only Dirección. */
  canIssueCopy: boolean;
  /** Someone asked for a copy; only told to who can issue it. */
  pendingCopy: PendingCopy | null;
  /** "Ver cambios" (HU-32). */
  canViewActivity: boolean;
}

export const signatureSelect = {
  signerName: true,
  signerRole: true,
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

function toClosureView(c: {
  reason: string;
  closedAt: Date;
  closedBy: { person: Parameters<typeof shownName>[0] };
}): ClosureView {
  return {
    reason: c.reason,
    closedByName: shownName(c.closedBy.person),
    closedAt: c.closedAt.toISOString(),
  };
}

export function toNoteView(
  note: EvolutionRow['notes'][number],
  evolutionRole: string | null,
): ClarificationNoteView {
  const role = note.signature.signerRole;
  return {
    id: note.id,
    text: note.text,
    signerRole: role === evolutionRole ? null : role,
    ...toSignatureView(note.signature),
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
    notes: e.notes.map((n) => toNoteView(n, signature.signerRole)),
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
    private readonly drafts: DraftsService,
    private readonly readAccess: ReadAccessService,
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
    const openable = openableRecords(user);
    const r =
      openable &&
      (await this.prisma.clinicalRecord.findFirst({
        where: { id, ...openable },
        include: {
          patient: { select: { id: true, person: true } },
          area: { select: { name: true } },
          therapist: { select: { person: true } },
          diagnoses: {
            orderBy: { recordedAt: 'desc' },
            take: 1,
            select: { status: true, text: true },
          },
          closures: {
            orderBy: { closedAt: 'desc' },
            include: {
              closedBy: { select: { person: true } },
              reopenedBy: { select: { person: true } },
            },
          },
          accesses: {
            where: { readerId: user.id, ...notEnded() },
            select: { expiresOn: true },
          },
          _count: {
            select: {
              evolutions: { where: { signatureId: { not: null } } },
              diagnoses: true,
            },
          },
        },
      }));
    if (!r) throw await this.deny('clinical_record_viewed', id, user, origin);
    await this.logRead('clinical_record_viewed', r, user, origin);
    const treating = treats(user, r);
    const writes = treating && r.closedAt === null;
    const onlyReads = !canRead(user, r);
    const canIssueCopy = issuesCopies(user) && !onlyReads;
    const [
      page,
      evolutionYears,
      draft,
      suggestedFormat,
      readers,
      copyRequest,
      pendingCopy,
    ] = await Promise.all([
      this.evolutionsPage(r.id, {}),
      this.evolutionYears(r.id),
      writes ? this.drafts.current(r.id, user.id) : null,
      writes ? this.drafts.suggestedFormat(r.id, user.id) : null,
      manages(user) ? this.readAccess.readers(r) : [],
      treating ? ownCopyRequest(this.prisma, r.id, user.id) : null,
      canIssueCopy ? pendingCopyOf(this.prisma, r.id) : null,
    ]);
    const [lastClosure] = r.closures;
    const pastClosures = r.closures.flatMap((c): PastClosureView[] =>
      c.reopenedAt && c.reopenedBy
        ? [
            {
              ...toClosureView(c),
              reopenedByName: shownName(c.reopenedBy.person),
              reopenedAt: c.reopenedAt.toISOString(),
            },
          ]
        : [],
    );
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
      closure:
        r.closedAt && lastClosure && !onlyReads
          ? toClosureView(lastClosure)
          : null,
      pastClosures: onlyReads ? [] : pastClosures,
      reopenedAt: r.closedAt ? null : (pastClosures[0]?.reopenedAt ?? null),
      evolutionCount: r._count.evolutions,
      evolutionYears,
      diagnosis: r.diagnoses[0] ?? null,
      diagnosisCount: r._count.diagnoses,
      canRecordDiagnosis: writes,
      isTreatingTherapist: treating,
      draft,
      suggestedFormat,
      canAddNote: r.closedAt ? can(PERMISSIONS.RECORDS_MANAGE) : treating,
      canClose: r.closedAt === null && (treating || manages(user)),
      canReopen: r.closedAt !== null && (treating || manages(user)),
      readableUntil:
        onlyReads && r.accesses[0] ? isoDay(r.accesses[0].expiresOn) : null,
      canGrantAccess: manages(user),
      readers,
      canRequestCopy: treating && can(PERMISSIONS.RECORDS_COPY_REQUEST),
      copyRequest,
      canIssueCopy,
      pendingCopy,
      canViewActivity: viewsActivity(user),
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
    const openable = openableRecords(user);
    const record =
      openable &&
      (await this.prisma.clinicalRecord.findFirst({
        where: { id, ...openable },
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
    await this.logRead(
      'clinical_record_evolutions_viewed',
      record,
      user,
      origin,
    );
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
    if (recordScopeOf(user) === 'all') return notFound();
    const expiredOn = await this.readAccess.expiredOn(id, user);
    return expiredOn ? accessExpired(expiredOn) : recordForbidden();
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

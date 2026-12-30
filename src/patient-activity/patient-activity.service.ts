import { Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import {
  actorOf,
  notFound,
  patientForbidden,
  viewsActivity,
} from '../clinical-records/clinical-access.js';
import { isoDay } from '../clinical-records/clinical-dates.js';
import { shownName } from '../clinical-records/clinical-names.js';
import { Prisma, type SessionModality } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  ACTIVITY_KINDS,
  KEEPS_READING,
  SAVES,
  shownActions,
} from './activity-kinds.js';
import type {
  ActivityExport,
  ActivityQuery,
} from './patient-activity.schemas.js';

/** Codes and data: the front writes the sentence (HU-32, criterion 4). */
export interface ActivityEvent {
  id: string;
  at: string;
  actorName: string | null;
  /** The role they had at that moment. */
  actorRole: string | null;
  action: string;
  denied: boolean;
  /** Openings gathered in this one (criterion 7); 1 in the rest. */
  times: number;
  area: string | null;
  details: string | null;
  changes: { label: string; before: string | null; after: string | null }[];
  /** The evolution that was signed or clarified. */
  session: { date: string; modality: SessionModality } | null;
}

export interface ActivityPage {
  /** For the filter "Historia clínica". */
  records: { id: string; area: string; therapistName: string }[];
  events: ActivityEvent[];
  total: number;
  page: number;
  pageSize: number;
  /** To ask for the other pages: what happens meanwhile doesn't move them. */
  until: string;
}

/** For the spreadsheet of "Exportar a Excel". */
export interface ExportedActivity {
  events: ActivityEvent[];
  /** More than events.length if it has over EXPORT_MAX. */
  total: number;
}

/** The newest ones: enough for years of a patient, and it can't hang. */
export const EXPORT_MAX = 10_000;

/** Events of a page (criterion 9). */
export const PAGE_SIZE = 50;

const VIEWS = [...ACTIVITY_KINDS.ACCESS, KEEPS_READING];

/** "Actividad" of a patient (HU-32): it only reads, and logs who did. */
@Injectable()
export class PatientActivityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  async list(
    patientId: string,
    query: ActivityQuery,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<ActivityPage> {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
      select: {
        clinicalRecords: {
          orderBy: [{ openedAt: 'asc' }, { createdAt: 'asc' }],
          select: {
            id: true,
            area: { select: { name: true } },
            therapist: { select: { person: true } },
          },
        },
      },
    });
    const log = (outcome: 'success' | 'denied') =>
      this.activityLog.recordBestEffort({
        ...actorOf(user, origin),
        action: 'patient_activity_viewed',
        entity: 'patient',
        entityId: patient ? patientId : undefined,
        patientId: patient ? patientId : undefined,
        outcome,
      });
    if (!viewsActivity(user)) {
      await log('denied');
      throw patientForbidden();
    }
    if (!patient) throw notFound();

    const until = query.until ?? new Date();
    const visits = await this.visits(patientId, query, until, {
      limit: PAGE_SIZE,
      offset: (query.page - 1) * PAGE_SIZE,
    });
    const events = await this.eventsOf(visits.rows);
    // Kept, but not listed: criterion 5 says which accesses show.
    await log('success');
    return {
      records: patient.clinicalRecords.map((r) => ({
        id: r.id,
        area: r.area.name,
        therapistName: shownName(r.therapist.person),
      })),
      events,
      total: visits.total,
      page: query.page,
      pageSize: PAGE_SIZE,
      until: until.toISOString(),
    };
  }

  /**
   * Everything the filters leave, to save outside EDIN. Unlike looking at it,
   * this can't go unlogged: if the row isn't written, nothing is given.
   */
  async export(
    patientId: string,
    filters: ActivityExport,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<ExportedActivity> {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
      select: { clinicalRecords: { select: { id: true } } },
    });
    const row = {
      ...actorOf(user, origin),
      action: 'patient_activity_exported',
      entity: 'patient',
      entityId: patient ? patientId : undefined,
      patientId: patient ? patientId : undefined,
    };
    if (!viewsActivity(user)) {
      await this.activityLog.recordBestEffort({ ...row, outcome: 'denied' });
      throw patientForbidden();
    }
    if (!patient) throw notFound();

    const visits = await this.visits(
      patientId,
      filters,
      filters.until ?? new Date(),
      { limit: EXPORT_MAX, offset: 0 },
    );
    const events = await this.eventsOf(visits.rows);
    await this.activityLog.record({
      ...row,
      // From a record's filter, it shows in that record too.
      clinicalRecordId: patient.clinicalRecords.find(
        (r) => r.id === filters.record,
      )?.id,
      // How many came out, and of which kind.
      details: [events.length, filters.kind].filter(Boolean).join(' · '),
      outcome: 'success',
    });
    return { events, total: visits.total };
  }

  /**
   * The events of the page. Openings of the same thing by the same person,
   * with less than half an hour between one and the next, come as one with
   * how many they were; the table keeps each (criterion 7). The same with
   * saving a section, except the saves that changed personal data: each one
   * shows its before and after. An admission has
   * no patient until it's assigned, so its events are found by its id.
   */
  private async visits(
    patientId: string,
    { record, kind }: ActivityExport,
    until: Date,
    { limit, offset }: { limit: number; offset: number },
  ): Promise<{ rows: { id: string; times: number }[]; total: number }> {
    const about = record
      ? Prisma.sql`(l.clinical_record_id = ${record}::uuid AND l.patient_id = ${patientId}::uuid)`
      : Prisma.sql`l.patient_id = ${patientId}::uuid`;
    const ofRecord = record
      ? Prisma.sql`AND a.clinical_record_id = ${record}::uuid`
      : Prisma.empty;
    const denied =
      !kind || kind === 'ACCESS'
        ? Prisma.sql`OR l.outcome = 'denied'`
        : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      { id: string; times: number; total: number }[]
    >`
      WITH shown AS (
        SELECT l.id, l.actor_id, l.occurred_at, l.action,
          CASE WHEN l.outcome = 'success' AND l.action IN (${Prisma.join(SAVES)})
              AND NOT EXISTS (SELECT FROM activity_change c WHERE c.activity_id = l.id)
              THEN concat_ws(':', l.action, l.entity_id, l.details)
            WHEN l.outcome <> 'success' OR l.action NOT IN (${Prisma.join(VIEWS)})
              THEN l.id::text
            WHEN l.action = ${KEEPS_READING}
              THEN 'clinical_record_viewed:' || l.entity_id
            ELSE l.action || ':' || l.entity_id
          END AS opened
        FROM activity_log l
        WHERE l.occurred_at <= ${until}
          AND (${about} OR (l.entity = 'admission' AND l.entity_id IN (
            SELECT a.id FROM admission a
            WHERE a.patient_id = ${patientId}::uuid ${ofRecord})))
          AND ((l.outcome = 'success' AND l.action IN (${Prisma.join(shownActions(kind))})) ${denied})
      ), marked AS (
        SELECT *, CASE WHEN occurred_at - lag(occurred_at) OVER same < interval '30 minutes'
          THEN 0 ELSE 1 END AS starts
        FROM shown
        WINDOW same AS (PARTITION BY actor_id, opened ORDER BY occurred_at, id)
      ), numbered AS (
        SELECT *, sum(starts) OVER (
          PARTITION BY actor_id, opened ORDER BY occurred_at, id) AS visit
        FROM marked
      ), visits AS (
        SELECT (array_agg(id ORDER BY occurred_at DESC, id))[1] AS id,
          max(occurred_at) AS at,
          greatest(1, count(*) FILTER (
            WHERE action NOT IN (${Prisma.join([KEEPS_READING, ...SAVES])})))::int AS times
        FROM numbered
        GROUP BY actor_id, opened, visit
      )
      SELECT v.id, v.times, t.total
      FROM (SELECT count(*)::int AS total FROM visits) t
      LEFT JOIN (
        SELECT * FROM visits ORDER BY at DESC, id
        LIMIT ${limit} OFFSET ${offset}
      ) v ON true
      ORDER BY v.at DESC, v.id`;
    return {
      total: rows[0]?.total ?? 0,
      // Past the last page there is still a row, with the total.
      rows: rows.filter((r) => r.id !== null),
    };
  }

  private async eventsOf(
    visits: { id: string; times: number }[],
  ): Promise<ActivityEvent[]> {
    const logs = await this.prisma.activityLog.findMany({
      where: { id: { in: visits.map((v) => v.id) } },
      include: {
        actor: true,
        clinicalRecord: { select: { area: { select: { name: true } } } },
        changes: { orderBy: { position: 'asc' } },
      },
    });
    const idsOf = (action: string) =>
      logs.flatMap((l) => (l.action === action && l.entityId) || []);
    const session = { select: { sessionDate: true, modality: true } } as const;
    const [evolutions, notes] = await Promise.all([
      this.prisma.evolution.findMany({
        where: { id: { in: idsOf('evolution_signed') } },
        select: { id: true, ...session.select },
      }),
      this.prisma.clarificationNote.findMany({
        where: { id: { in: idsOf('clarification_note_signed') } },
        select: { id: true, evolution: session },
      }),
    ]);
    const sessions = new Map([
      ...evolutions.map((e) => [e.id, e] as const),
      ...notes.map((n) => [n.id, n.evolution] as const),
    ]);
    const byId = new Map(logs.map((l) => [l.id, l]));
    return visits.map(({ id, times }) => {
      const l = byId.get(id)!;
      const signed = l.entityId ? sessions.get(l.entityId) : undefined;
      return {
        id,
        at: l.occurredAt.toISOString(),
        actorName: l.actor && shownName(l.actor),
        actorRole: l.actorRole,
        action:
          l.action === KEEPS_READING && l.outcome === 'success'
            ? 'clinical_record_viewed'
            : l.action,
        denied: l.outcome === 'denied',
        times,
        area: l.clinicalRecord?.area.name ?? null,
        details: l.details,
        changes: l.changes.map(({ label, before, after }) => ({
          label,
          before,
          after,
        })),
        session: signed
          ? { date: isoDay(signed.sessionDate), modality: signed.modality }
          : null,
      };
    });
  }
}

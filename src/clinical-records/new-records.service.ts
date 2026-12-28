import { Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type AreaTherapists,
  areasWithTherapists,
  findTherapistOf,
} from './area-therapists.js';
import {
  actorOf,
  conflict,
  manages,
  notFound,
  patientForbidden,
} from './clinical-access.js';
import { centerDay } from './clinical-dates.js';
import { shownName } from './clinical-names.js';
import type { OpenRecordInput } from './clinical-records.schemas.js';
import type { Tx } from './record-access.service.js';

/** An area of "Abrir historia clínica" (HU-57, criteria 2 and 3). */
export interface RecordOption extends AreaTherapists {
  /** "Ya tiene una historia clínica abierta en [área] con [terapeuta]." */
  openRecord: { id: string; therapistName: string } | null;
  /** The last one closed in the area, to offer reopening it (HU-59). */
  closedRecord: { id: string; therapistName: string; closedOn: string } | null;
}

/**
 * Dirección opens a clinical record for someone who already is a patient
 * (HU-57): in another area, or with another therapist once theirs was
 * closed. Nobody is told: the new therapist only sees their own record.
 */
@Injectable()
export class NewRecordsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  async options(
    patientId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<RecordOption[]> {
    await this.authorize(patientId, user, origin);
    const [areas, records] = await Promise.all([
      areasWithTherapists(this.prisma),
      this.prisma.clinicalRecord.findMany({
        where: { patientId },
        orderBy: { closedAt: 'desc' },
        select: {
          id: true,
          areaId: true,
          closedAt: true,
          therapist: { select: { person: true } },
        },
      }),
    ]);
    return areas.map((area) => {
      const inArea = records.filter((r) => r.areaId === area.id);
      const record = inArea.find((r) => !r.closedAt);
      const closed = inArea.find((r) => r.closedAt);
      return {
        ...area,
        openRecord: record
          ? { id: record.id, therapistName: shownName(record.therapist.person) }
          : null,
        closedRecord: closed?.closedAt
          ? {
              id: closed.id,
              therapistName: shownName(closed.therapist.person),
              closedOn: centerDay(closed.closedAt),
            }
          : null,
      };
    });
  }

  async open(
    patientId: string,
    { areaId, therapistId }: OpenRecordInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<{ id: string }> {
    await this.authorize(patientId, user, origin);
    const run = async (tx: Tx) => {
      const chosen = await findTherapistOf(tx, areaId, therapistId);
      if (!chosen) throw conflict('THERAPIST_UNAVAILABLE');
      const taken = await tx.clinicalRecord.findFirst({
        where: { patientId, areaId, closedAt: null },
        select: { id: true, therapist: { select: { person: true } } },
      });
      if (taken) {
        throw conflict('AREA_TAKEN', {
          clinicalRecordId: taken.id,
          area: chosen.area.name,
          therapistName: shownName(taken.therapist.person),
        });
      }
      const { id } = await tx.clinicalRecord.create({
        data: {
          patientId,
          areaId,
          therapistId,
          openedAt: new Date(centerDay(new Date())),
        },
      });
      return {
        id,
        details: `${chosen.area.name} · ${shownName(chosen.therapist.person)}`,
      };
    };
    let opened: { id: string; details: string };
    try {
      opened = await this.prisma.$transaction(run);
    } catch (err) {
      const crossed =
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002';
      if (!crossed) throw err;
      // Opened by someone else at that very moment (criterion 7): this time
      // it finds theirs.
      opened = await this.prisma.$transaction(run);
    }
    await this.log(patientId, user, origin, 'success', opened);
    return { id: opened.id };
  }

  private async authorize(
    patientId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
      select: { id: true },
    });
    if (patient && manages(user)) return;
    await this.log(patient?.id, user, origin, 'denied');
    throw manages(user) ? notFound() : patientForbidden();
  }

  private async log(
    patientId: string | undefined,
    user: SessionUser,
    origin: RequestOrigin,
    outcome: 'success' | 'denied',
    opened?: { id: string; details: string },
  ): Promise<void> {
    await this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action: 'clinical_record_opened',
      entity: 'clinical_record',
      entityId: opened?.id,
      patientId,
      clinicalRecordId: opened?.id,
      outcome,
      details: opened?.details,
    });
  }
}

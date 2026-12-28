import { Injectable } from '@nestjs/common';
import type { RequestOrigin } from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ACTIVE_THERAPIST } from './area-therapists.js';
import { conflict, manages, notFound } from './clinical-access.js';
import { addMonth, centerDay, isoDay } from './clinical-dates.js';
import { shownName } from './clinical-names.js';
import {
  RecordAccessService,
  type RecordRow,
} from './record-access.service.js';
import { notEnded } from './record-readers.js';

/** GET /clinical-records/:id/access-options (HU-30, criterion 2). */
export interface AccessOptions {
  /** The other therapists of the patient who can't read it yet. */
  candidates: {
    id: string;
    firstName: string;
    lastName: string;
    /** Where they treat this patient. */
    areas: string[];
  }[];
  /** Last day they could read it, if it's given today. */
  until: string;
}

/** "Con acceso de lectura: [terapeuta], hasta el [fecha]" (criterion 7). */
export interface ReaderItem {
  accessId: string;
  name: string;
  until: string;
}

/** Who treats the patient now, besides the one in charge of the record. */
const treatsPatientOf = (
  record: Pick<RecordRow, 'patientId' | 'therapistId'>,
) =>
  ({
    ...ACTIVE_THERAPIST,
    id: { not: record.therapistId },
    clinicalRecords: { some: { patientId: record.patientId, closedAt: null } },
  }) satisfies Prisma.UserWhereInput;

/** Dirección gives and removes access to read a record (HU-30). */
@Injectable()
export class ReadAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: RecordAccessService,
  ) {}

  async options(
    recordId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<AccessOptions> {
    const record = await this.access.authorize(
      recordId,
      { user, origin, action: 'record_access_granted' },
      () => manages(user),
    );
    const therapists = await this.prisma.user.findMany({
      where: {
        ...treatsPatientOf(record),
        recordAccesses: {
          none: { clinicalRecordId: recordId, ...notEnded() },
        },
      },
      select: {
        id: true,
        person: true,
        clinicalRecords: {
          where: { patientId: record.patientId, closedAt: null },
          select: { area: { select: { name: true } } },
        },
      },
    });
    return {
      candidates: therapists
        .map((t) => ({
          id: t.id,
          firstName: t.person.preferredName ?? t.person.firstName,
          lastName: t.person.lastName,
          areas: t.clinicalRecords
            .map((r) => r.area.name)
            .sort((a, b) => a.localeCompare(b, 'es')),
        }))
        .sort(
          (a, b) =>
            a.lastName.localeCompare(b.lastName, 'es') ||
            a.firstName.localeCompare(b.firstName, 'es'),
        ),
      until: addMonth(centerDay(new Date())),
    };
  }

  /** "Dar acceso": to read, until the same day of the next month. */
  async grant(
    recordId: string,
    therapistId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const attempt = { user, origin, action: 'record_access_granted' };
    const { record, details } = await this.access.change(
      recordId,
      attempt,
      () => manages(user),
      async (tx, record) => {
        const reader = await tx.user.findFirst({
          where: { AND: [treatsPatientOf(record), { id: therapistId }] },
          select: { person: true },
        });
        if (!reader) throw conflict('THERAPIST_UNAVAILABLE');
        const row = { clinicalRecordId: recordId, readerId: therapistId };
        const inForce = await tx.recordAccess.count({
          where: { ...row, ...notEnded() },
        });
        if (inForce > 0) throw conflict('ALREADY_GRANTED');
        // The index allows one without ending: this one ended on its own.
        const now = new Date();
        await tx.recordAccess.updateMany({
          where: { ...row, endedAt: null },
          data: { endedAt: now, endReason: 'EXPIRED' },
        });
        const until = addMonth(centerDay(now));
        await tx.recordAccess.create({
          data: {
            ...row,
            grantedById: user.id,
            grantedAt: now,
            expiresOn: new Date(until),
          },
        });
        return { record, details: `${shownName(reader.person)} · ${until}` };
      },
    );
    await this.access.log(record, attempt, 'success', details);
  }

  /** "Quitar acceso". Twice is the same as once. */
  async revoke(
    recordId: string,
    accessId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const attempt = { user, origin, action: 'record_access_revoked' };
    const { record, details } = await this.access.change(
      recordId,
      attempt,
      () => manages(user),
      async (tx, record) => {
        const access = await tx.recordAccess.findFirst({
          where: { id: accessId, clinicalRecordId: recordId },
          include: { reader: { select: { person: true } } },
        });
        if (!access) throw notFound();
        if (access.endedAt) return { record, details: null };
        await tx.recordAccess.update({
          where: { id: accessId },
          data: {
            endedAt: new Date(),
            endReason: 'REVOKED',
            endedById: user.id,
          },
        });
        return {
          record,
          details: `${shownName(access.reader.person)} · ${isoDay(access.expiresOn)}`,
        };
      },
    );
    if (details) await this.access.log(record, attempt, 'success', details);
  }

  /** Who can read it now, for Dirección. */
  async readers(
    record: Pick<RecordRow, 'id' | 'patientId' | 'therapistId'>,
  ): Promise<ReaderItem[]> {
    const rows = await this.prisma.recordAccess.findMany({
      where: {
        clinicalRecordId: record.id,
        ...notEnded(),
        reader: treatsPatientOf(record),
      },
      orderBy: { grantedAt: 'asc' },
      include: { reader: { select: { person: true } } },
    });
    return rows.map((a) => ({
      accessId: a.id,
      name: shownName(a.reader.person),
      until: isoDay(a.expiresOn),
    }));
  }

  /**
   * The day their access to a record ran out, if that's why they can't open
   * it (criterion 10): null if it was removed, or there never was one.
   */
  async expiredOn(recordId: string, user: SessionUser): Promise<string | null> {
    const last = await this.prisma.recordAccess.findFirst({
      where: { clinicalRecordId: recordId, readerId: user.id },
      orderBy: { grantedAt: 'desc' },
    });
    if (!last || (last.endReason && last.endReason !== 'EXPIRED')) return null;
    const day = isoDay(last.expiresOn);
    return day < centerDay(new Date()) ? day : null;
  }
}

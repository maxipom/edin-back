import { BadRequestException, Injectable } from '@nestjs/common';
import type { RequestOrigin } from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import { type DiagnosisStatus, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { canRead, conflict, manages, treats } from './clinical-access.js';
import { shownName } from './clinical-names.js';
import type { CloseInput, DiagnosisInput } from './clinical-records.schemas.js';
import {
  RecordAccessService,
  type RecordRow,
  requireOpen,
  type Tx,
} from './record-access.service.js';
import { endAccesses, wasLetRead } from './record-readers.js';

/** A row of "Historial del diagnóstico" (HU-60, criterion 4). */
export interface DiagnosisEntry {
  id: string;
  status: DiagnosisStatus;
  text: string;
  recordedByName: string;
  /** Their license when they recorded it. */
  licenseNumber: string | null;
  recordedAt: string;
  /** Another one corrected it: "Error" (criterion 6). */
  wrong: boolean;
}

/** The course of the treatment: diagnosis (HU-60) and closing (HU-23) and
 * reopening (HU-59). */
@Injectable()
export class TreatmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: RecordAccessService,
  ) {}

  /** Newest first: the first one is in force. */
  async diagnoses(
    recordId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<DiagnosisEntry[]> {
    const attempt = { user, origin, action: 'diagnoses_viewed' };
    const letRead = await wasLetRead(this.prisma, user, recordId);
    await this.access.authorize(
      recordId,
      attempt,
      (r) => letRead || canRead(user, r),
    );
    const rows = await this.prisma.diagnosis.findMany({
      where: { clinicalRecordId: recordId },
      orderBy: { recordedAt: 'desc' },
      include: {
        recordedBy: { select: { person: true } },
        correctedBy: { select: { id: true } },
      },
    });
    return rows.map((d) => ({
      id: d.id,
      status: d.status,
      text: d.text,
      recordedByName: shownName(d.recordedBy.person),
      licenseNumber: d.licenseNumber,
      recordedAt: d.recordedAt.toISOString(),
      wrong: d.correctedBy !== null,
    }));
  }

  /**
   * Records or updates the diagnosis (HU-60): always a new row, so the
   * history keeps every one. It isn't signed (Maxi, 26/12/2026). With
   * `correctsId`, the previous one was a mistake and stays marked so.
   */
  async recordDiagnosis(
    recordId: string,
    input: DiagnosisInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const action = input.correctsId
      ? 'diagnosis_corrected'
      : 'diagnosis_recorded';
    const attempt = { user, origin, action };
    const record = await this.access.change(
      recordId,
      attempt,
      (r) => treats(user, r),
      async (tx, r) => {
        requireOpen(r);
        const current = await tx.diagnosis.findFirst({
          where: { clinicalRecordId: recordId },
          orderBy: { recordedAt: 'desc' },
        });
        // Someone changed it in another tab: they'd correct another one.
        if (input.correctsId && input.correctsId !== current?.id) {
          throw conflict('DIAGNOSIS_CHANGED');
        }
        if (current?.status === input.status && current.text === input.text) {
          throw new BadRequestException({
            statusCode: 400,
            code: 'VALIDATION',
            fields: { text: 'UNCHANGED' },
          });
        }
        const { licenseNumber } = await tx.user.findUniqueOrThrow({
          where: { id: user.id },
          select: { licenseNumber: true },
        });
        await tx.diagnosis.create({
          data: {
            clinicalRecordId: recordId,
            ...input,
            recordedById: user.id,
            licenseNumber,
            recordedAt: new Date(),
          },
        });
        return r;
      },
    );
    await this.access.log(record, attempt, 'success');
  }

  /**
   * Whether the treating therapist left an evolution without signing: the
   * dialog warns Dirección before closing (HU-23, criterion 5). Asked only
   * then, and only by who can close: no other screen tells (HU-24).
   */
  async closeCheck(
    recordId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<{ hasDraft: boolean }> {
    const attempt = { user, origin, action: 'clinical_record_closed' };
    await this.access.authorize(recordId, attempt, (r) => maySteer(user, r));
    const drafts = await this.prisma.evolution.count({
      where: {
        clinicalRecordId: recordId,
        signatureId: null,
        discardedAt: null,
      },
    });
    return { hasDraft: drafts > 0 };
  }

  /**
   * "Cerrar tratamiento" (HU-23): the treating therapist on their own, or
   * Dirección. The therapist has to sign or discard their draft first; with
   * Dirección it stays there, in case the record is reopened (criterion 5).
   */
  async close(
    recordId: string,
    { reason }: CloseInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const attempt = { user, origin, action: 'clinical_record_closed' };
    const record = await this.access.change(
      recordId,
      attempt,
      (r) => maySteer(user, r),
      async (tx, r) => {
        if (r.closedAt) throw conflict('ALREADY_CLOSED');
        const ownDraft = await tx.evolution.count({
          where: {
            clinicalRecordId: recordId,
            authorId: user.id,
            signatureId: null,
            discardedAt: null,
          },
        });
        if (ownDraft > 0) throw conflict('DRAFT_PENDING');
        const closedAt = new Date();
        await tx.clinicalRecordClosure.create({
          data: {
            clinicalRecordId: recordId,
            reason,
            closedById: user.id,
            closedAt,
          },
        });
        await tx.clinicalRecord.update({
          where: { id: recordId },
          data: { closedAt },
        });
        // Without treating the patient, they don't read what others wrote
        // either (HU-30, criterion 8).
        const treatsElsewhere = await tx.clinicalRecord.count({
          where: {
            patientId: r.patientId,
            therapistId: r.therapistId,
            closedAt: null,
          },
        });
        if (treatsElsewhere === 0) {
          await endAccesses(
            tx,
            { readerId: r.therapistId, patientId: r.patientId },
            'TREATMENT_CLOSED',
            user.id,
          );
        }
        return r;
      },
    );
    await this.access.log(record, attempt, 'success');
  }

  /**
   * "Reabrir tratamiento" (HU-59): Dirección, or the therapist who had it.
   * It goes on where it was, with the same therapist and its history; the
   * closure keeps who reopened it. Dirección learns what stops it; the
   * therapist only that it can't be (REOPEN_BLOCKED), because the reason
   * would tell them who else treats the patient (criterion 4).
   */
  async reopen(
    recordId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const attempt = { user, origin, action: 'clinical_record_reopened' };
    const allowed = (r: RecordRow) => maySteer(user, r);
    const blocked = (code: string, extra: Record<string, unknown>) =>
      manages(user) ? conflict(code, extra) : conflict('REOPEN_BLOCKED');
    try {
      const record = await this.access.change(
        recordId,
        attempt,
        allowed,
        async (tx, r) => {
          if (!r.closedAt) throw conflict('ALREADY_OPEN');
          const taken = await this.openInSameArea(tx, r);
          if (taken) throw blocked('AREA_TAKEN', taken);
          const therapist = await tx.user.findUniqueOrThrow({
            where: { id: r.therapistId },
            select: {
              person: true,
              status: true,
              roles: {
                where: {
                  role: {
                    active: true,
                    permissions: { some: { permission: 'RECORDS_TREAT' } },
                  },
                },
                take: 1,
              },
            },
          });
          if (therapist.status !== 'ACTIVE' || therapist.roles.length === 0) {
            throw blocked('THERAPIST_INACTIVE', {
              therapistName: shownName(therapist.person),
            });
          }
          await tx.clinicalRecordClosure.updateMany({
            where: { clinicalRecordId: recordId, reopenedAt: null },
            data: { reopenedAt: new Date(), reopenedById: user.id },
          });
          await tx.clinicalRecord.update({
            where: { id: recordId },
            data: { closedAt: null },
          });
          return r;
        },
      );
      await this.access.log(record, attempt, 'success');
    } catch (err) {
      // Another record of that area was opened at the same time: the index
      // of one open record per patient and area stopped this one.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const record = await this.access.authorize(recordId, attempt, allowed);
        const taken = await this.openInSameArea(this.prisma, record);
        throw blocked('AREA_TAKEN', taken ?? {});
      }
      throw err;
    }
  }

  private async openInSameArea(
    db: Pick<Tx, 'clinicalRecord'>,
    record: RecordRow,
  ): Promise<{ therapistName: string } | null> {
    const open = await db.clinicalRecord.findFirst({
      where: {
        patientId: record.patientId,
        areaId: record.areaId,
        closedAt: null,
        id: { not: record.id },
      },
      select: { therapist: { select: { person: true } } },
    });
    return open && { therapistName: shownName(open.therapist.person) };
  }
}

/** Closes and reopens: the treating therapist or Dirección (HU-23, HU-59). */
const maySteer = (user: SessionUser, record: RecordRow): boolean =>
  treats(user, record) || manages(user);

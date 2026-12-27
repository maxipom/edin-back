import { BadRequestException, Injectable } from '@nestjs/common';
import type { RequestOrigin } from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import type { DiagnosisStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { canRead, treats } from './clinical-access.js';
import { shownName } from './clinical-names.js';
import type { DiagnosisInput } from './clinical-records.schemas.js';
import { RecordAccessService, requireOpen } from './record-access.service.js';

/** A row of "Historial del diagnóstico" (HU-60, criterion 4). */
export interface DiagnosisEntry {
  id: string;
  status: DiagnosisStatus;
  text: string;
  recordedByName: string;
  /** Their license when they recorded it. */
  licenseNumber: string | null;
  recordedAt: string;
}

/** The course of the treatment: diagnosis (HU-60). */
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
    await this.access.authorize(recordId, attempt, (r) => canRead(user, r));
    const rows = await this.prisma.diagnosis.findMany({
      where: { clinicalRecordId: recordId },
      orderBy: { recordedAt: 'desc' },
      include: { recordedBy: { select: { person: true } } },
    });
    return rows.map((d) => ({
      id: d.id,
      status: d.status,
      text: d.text,
      recordedByName: shownName(d.recordedBy.person),
      licenseNumber: d.licenseNumber,
      recordedAt: d.recordedAt.toISOString(),
    }));
  }

  /**
   * Records or updates the diagnosis (HU-60): always a new row, so the
   * history keeps every one. It isn't signed (Maxi, 26/12/2026).
   */
  async recordDiagnosis(
    recordId: string,
    input: DiagnosisInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const attempt = { user, origin, action: 'diagnosis_recorded' };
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
}

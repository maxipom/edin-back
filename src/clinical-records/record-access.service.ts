import { Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { actorOf, conflict, recordDenial } from './clinical-access.js';

const recordSelect = {
  id: true,
  patientId: true,
  therapistId: true,
  areaId: true,
  closedAt: true,
} satisfies Prisma.ClinicalRecordSelect;

/** What the rules need to know about a record. */
export type RecordRow = Prisma.ClinicalRecordGetPayload<{
  select: typeof recordSelect;
}>;

export type Tx = Prisma.TransactionClient;

/** Who is asking, and what for (`action` is the activity log's). */
export interface Attempt {
  user: SessionUser;
  origin: RequestOrigin;
  action: string;
}

/**
 * The way in for everything that writes in a clinical record: who may, and
 * one change at a time per record.
 */
@Injectable()
export class RecordAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /** The record, if `allowed`. If not: 403 (or 404), and it's logged. */
  async authorize(
    id: string,
    attempt: Attempt,
    allowed: (record: RecordRow) => boolean,
  ): Promise<RecordRow> {
    const record = await this.prisma.clinicalRecord.findUnique({
      where: { id },
      select: recordSelect,
    });
    if (record && allowed(record)) return record;
    await this.log(record, attempt, 'denied');
    throw recordDenial(attempt.user, record);
  }

  /**
   * Runs a change in a transaction that holds the record's row: closing it,
   * signing and saving the draft wait for each other instead of crossing.
   * `allowed` is checked again under the lock, because the record may have
   * changed hands while waiting.
   */
  async change<T>(
    id: string,
    attempt: Attempt,
    allowed: (record: RecordRow) => boolean,
    run: (tx: Tx, record: RecordRow) => Promise<T>,
  ): Promise<T> {
    await this.authorize(id, attempt, allowed);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM clinical_record WHERE id = ${id}::uuid FOR UPDATE`;
      const record = await tx.clinicalRecord.findUniqueOrThrow({
        where: { id },
        select: recordSelect,
      });
      if (!allowed(record)) throw recordDenial(attempt.user, record);
      return run(tx, record);
    });
  }

  /** Best effort. Signatures don't use it: they log in their transaction. */
  async log(
    record: RecordRow | null,
    { user, origin, action }: Attempt,
    outcome: 'success' | 'denied',
    details?: string,
  ): Promise<void> {
    await this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action,
      entity: 'clinical_record',
      entityId: record?.id,
      patientId: record?.patientId,
      clinicalRecordId: record?.id,
      outcome,
      details,
    });
  }
}

/** Closed records are read-only (HU-23, criterion 6). */
export function requireOpen(record: RecordRow): void {
  if (record.closedAt) throw conflict('RECORD_CLOSED');
}

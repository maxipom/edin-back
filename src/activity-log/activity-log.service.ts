import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** HTTP request data stored with each event. */
export interface RequestOrigin {
  ip?: string | undefined;
  userAgent?: string | undefined;
}

/** Personal data before and after, as the person reads it. */
export interface DataChange {
  label: string;
  before: string | null;
  after: string | null;
}

export interface ActivityEvent {
  /** Person who performed the action; null if nobody was identified. */
  actorId: string | null;
  action: string;
  entity: string;
  entityId?: string | undefined;
  /** Clinical events: the actor's roles at that moment ("Terapeuta, Admisión"). */
  actorRole?: string | undefined;
  /** Clinical events: whose data it was about (HU-32 reads the log by them). */
  patientId?: string | undefined;
  clinicalRecordId?: string | undefined;
  /** failure: the action was attempted and did not complete (e.g. mail down). */
  outcome: 'success' | 'denied' | 'failure';
  details?: string | undefined;
  /** Personal data that changed (HU-32). Never clinical answers. */
  changes?: DataChange[] | undefined;
  origin: RequestOrigin;
}

/**
 * Activity log (ADR-004). Append-only: rows are never updated or deleted
 * (the database refuses it). What isn't in patient-activity/activity-kinds.ts
 * doesn't show in "Actividad" (HU-32): new clinical actions go there too.
 * Never put clinical content (texts, diagnoses, reasons) in `details`.
 */
@Injectable()
export class ActivityLogService {
  private readonly logger = new Logger(ActivityLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * `db`: pass the transaction of the change being logged, so the change and
   * its log row are saved together or not at all.
   */
  async record(
    event: ActivityEvent,
    db: Pick<Prisma.TransactionClient, 'activityLog'> = this.prisma,
  ): Promise<void> {
    await db.activityLog.create({
      data: {
        actorId: event.actorId,
        actorRole: event.actorRole ?? null,
        action: event.action,
        entity: event.entity,
        entityId: event.entityId ?? null,
        patientId: event.patientId ?? null,
        clinicalRecordId: event.clinicalRecordId ?? null,
        outcome: event.outcome,
        details: event.details ?? null,
        ip: event.origin.ip ?? null,
        userAgent: event.origin.userAgent ?? null,
        ...(event.changes?.length
          ? {
              changes: {
                create: event.changes.map((c, position) => ({
                  ...c,
                  position,
                })),
              },
            }
          : {}),
      },
    });
  }

  /**
   * For reads: if the log can't be written the person still gets their
   * answer (Maxi's rule, 11/12/2026), and the failure is logged loudly, with
   * ids only. Signatures and copies must not use this: they are saved
   * together with their log row or not at all (27/12/2026).
   */
  async recordBestEffort(event: ActivityEvent): Promise<void> {
    try {
      await this.record(event);
    } catch (err) {
      const kind = err instanceof Error ? err.name : typeof err;
      this.logger.error(
        `Could not write ${event.action} (${event.outcome}) for ${event.entity} ${event.entityId ?? '-'} to the activity log (${kind})`,
      );
    }
  }
}

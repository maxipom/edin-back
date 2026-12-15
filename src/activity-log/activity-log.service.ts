import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** HTTP request data stored with each event. */
export interface RequestOrigin {
  ip?: string | undefined;
  userAgent?: string | undefined;
}

export interface ActivityEvent {
  /** Person who performed the action; null if nobody was identified. */
  actorId: string | null;
  action: string;
  entity: string;
  entityId?: string | undefined;
  /** failure: the action was attempted and did not complete (e.g. mail down). */
  outcome: 'success' | 'denied' | 'failure';
  details?: string | undefined;
  origin: RequestOrigin;
}

/**
 * Activity log (ADR-004). Append-only: rows are never updated or deleted.
 * Signatures and clinical record access will use it too.
 */
@Injectable()
export class ActivityLogService {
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
        action: event.action,
        entity: event.entity,
        entityId: event.entityId ?? null,
        outcome: event.outcome,
        details: event.details ?? null,
        ip: event.origin.ip ?? null,
        userAgent: event.origin.userAgent ?? null,
      },
    });
  }
}

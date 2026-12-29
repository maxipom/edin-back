import {
  type ExecutionContext,
  type ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import {
  ActivityLogService,
  type DataChange,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { PermissionGuard } from '../auth/permissions.js';
import { originOf } from '../auth/request-origin.js';
import type { SessionUser } from '../auth/session-user.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  actorOf,
  conflict,
  notFound,
} from '../clinical-records/clinical-access.js';
import { shownName } from '../clinical-records/clinical-names.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  type LONG_TRANSACTION,
  PrismaService,
} from '../prisma/prisma.service.js';
import { type AnswerValue, Answers, FORM_SECTIONS } from './admission-form.js';

export type Tx = Prisma.TransactionClient;

const admissionInclude = {
  template: { include: { sections: FORM_SECTIONS } },
  // Also the removed ones: they may be in the photo.
  addedSections: FORM_SECTIONS,
  assignedBy: { select: { person: true } },
  closures: {
    orderBy: { closedAt: 'desc' },
    include: {
      closedBy: { select: { person: true } },
      reactivatedBy: { select: { person: true } },
    },
  },
} satisfies Prisma.AdmissionInclude;

/** An admission with its form, and who ended it. */
export type FullAdmission = Prisma.AdmissionGetPayload<{
  include: typeof admissionInclude;
}>;

/** PermissionGuard that leaves the denied attempts in the activity log. */
@Injectable()
export class AdmissionsGuard extends PermissionGuard {
  constructor(
    reflector: Reflector,
    private readonly activityLog: ActivityLogService,
  ) {
    super(reflector);
  }

  override canActivate(ctx: ExecutionContext): boolean {
    try {
      return super.canActivate(ctx);
    } catch (err) {
      const req = ctx
        .switchToHttp()
        .getRequest<Request & { session?: ValidSession }>();
      if (req.session) {
        const id = req.params['id'];
        void this.activityLog.recordBestEffort({
          ...actorOf(req.session.user, originOf(req)),
          action: 'admissions_access',
          entity: 'admission',
          // Guards run before the pipes: it may not be an id.
          entityId: typeof id === 'string' && isUuid(id) ? id : undefined,
          outcome: 'denied',
        });
      }
      throw err as ForbiddenException;
    }
  }
}

const isUuid = (text: string) =>
  /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(text);

/** Reads an admission, and changes it one person at a time. */
@Injectable()
export class AdmissionAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  async find(id: string, db: Tx = this.prisma): Promise<FullAdmission> {
    const admission = await db.admission.findUnique({
      where: { id },
      include: admissionInclude,
    });
    if (!admission) throw notFound();
    return admission;
  }

  /**
   * The answers in force or, once a therapist was assigned, the photo of
   * that moment (HU-14, criterion 9.c). `latest`: also the ones written
   * later, from the patient's page (HU-16).
   */
  async answers(
    admission: FullAdmission,
    db: Tx = this.prisma,
    { latest = false } = {},
  ) {
    const photo =
      admission.assignedAt && !latest
        ? Prisma.sql`AND answered_at <= (
            SELECT assigned_at FROM admission WHERE id = ${admission.id}::uuid)`
        : Prisma.empty;
    // Only the one in force of each question: with autosave, a long text
    // leaves a row at every pause.
    const rows = await db.$queryRaw<AnswerValue[]>`
      SELECT DISTINCT ON (question_id, entry)
        question_id AS "questionId", entry, value
      FROM admission_answer
      WHERE admission_id = ${admission.id}::uuid ${photo}
      ORDER BY question_id, entry, answered_at DESC`;
    return new Answers(rows);
  }

  /**
   * Runs a change in a transaction that holds the admission's row: saving a
   * section, assigning, closing and reactivating wait for each other. If a
   * unique index stops it (someone else loaded the same DNI, or opened the
   * same record, at that very moment) it runs once more, and this time it
   * finds what they did and gives the right answer.
   */
  async change<T>(
    id: string,
    run: (tx: Tx, admission: FullAdmission) => Promise<T>,
    options?: typeof LONG_TRANSACTION,
  ): Promise<T> {
    const attempt = () =>
      this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM admission WHERE id = ${id}::uuid FOR UPDATE`;
        return run(tx, await this.find(id, tx));
      }, options);
    try {
      return await attempt();
    } catch (err) {
      const crossed =
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002';
      if (!crossed) throw err;
      return attempt();
    }
  }

  /** Best effort. Never the reason of a closure, nor any answer. */
  async log(
    admission: Pick<FullAdmission, 'id' | 'patientId' | 'clinicalRecordId'>,
    user: SessionUser,
    origin: RequestOrigin,
    action: string,
    details?: string,
    changes?: DataChange[],
  ): Promise<void> {
    await this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action,
      entity: 'admission',
      entityId: admission.id,
      patientId: admission.patientId ?? undefined,
      clinicalRecordId: admission.clinicalRecordId ?? undefined,
      details,
      changes,
      outcome: 'success',
    });
  }
}

/** "Esta admisión cambió": someone assigned or closed it in the meantime. */
export function requireInProgress(admission: FullAdmission): void {
  if (admission.assignedAt) {
    throw conflict('ADMISSION_CHANGED', {
      state: 'STARTED',
      byName: admission.assignedBy && shownName(admission.assignedBy.person),
    });
  }
  if (admission.closedAt) {
    const closure = admission.closures[0];
    throw conflict('ADMISSION_CHANGED', {
      state: 'CLOSED',
      byName: closure ? shownName(closure.closedBy.person) : null,
    });
  }
}

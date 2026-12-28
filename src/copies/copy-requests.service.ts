import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { PERMISSIONS } from '../auth/permissions.js';
import type { SessionUser } from '../auth/session-user.js';
import {
  actorOf,
  conflict,
  notFound,
  patientForbidden,
  recordForbidden,
  treats,
} from '../clinical-records/clinical-access.js';
import {
  RecordAccessService,
  type RecordRow,
  type Tx,
} from '../clinical-records/record-access.service.js';
import { shownFirstName } from '../common/person-name.js';
import type { Env } from '../config/env.js';
import { type CopyRequest, Prisma } from '../generated/prisma/client.js';
import { MailSender } from '../mail/mail-sender.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CopyRequestInput } from './copies.schemas.js';
import { copyRequestEmail } from './copy-request-email.js';
import { dueAt, issuesCopies } from './copy-request.js';

/** Asking Dirección for a copy (HU-28), and what happens to the request. */
@Injectable()
export class CopyRequestsService {
  private readonly logger = new Logger(CopyRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: RecordAccessService,
    private readonly activityLog: ActivityLogService,
    private readonly mail: MailSender,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Only the treating therapist, also with the record closed. */
  async create(
    recordId: string,
    input: CopyRequestInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const attempt = { user, origin, action: 'copy_requested' };
    const allowed = (r: RecordRow) =>
      treats(user, r) &&
      user.permissions.includes(PERMISSIONS.RECORDS_COPY_REQUEST);
    let request: CopyRequest;
    try {
      request = await this.access.change(
        recordId,
        attempt,
        allowed,
        async (tx, record) => {
          const created = await tx.copyRequest.create({
            data: {
              ...input,
              patientId: record.patientId,
              clinicalRecordId: recordId,
              requestedById: user.id,
            },
          });
          await this.log(tx, created, user, origin, 'copy_requested');
          return created;
        },
      );
    } catch (err) {
      // The index of one pending per record. Theirs or someone else's: the
      // answer is the same, so it doesn't tell (criterion 5).
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw conflict('COPY_PENDING');
      }
      throw err;
    }
    await this.notify(request);
  }

  /**
   * "Cancelar solicitud": who sent it, while it's pending (criterion 10).
   * Also if they no longer treat the patient or lost the permission: it's
   * theirs, and it changes nothing in the record, so it doesn't lock it.
   */
  async cancel(
    id: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const request = await this.prisma.copyRequest.findUnique({ where: { id } });
    if (request?.requestedById !== user.id) {
      await this.logDenied(request, user, origin, 'copy_request_cancelled');
      throw recordForbidden();
    }
    await this.prisma.$transaction(async (tx) => {
      await resolveRequest(tx, id, 'CANCELLED', user.id);
      await this.log(tx, request, user, origin, 'copy_request_cancelled');
    });
  }

  /** "Descartar solicitud": Dirección (HU-29, criterion 1). */
  async discard(
    id: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const request = await this.prisma.copyRequest.findUnique({ where: { id } });
    if (!issuesCopies(user)) {
      await this.logDenied(request, user, origin, 'copy_request_discarded');
      throw patientForbidden();
    }
    if (!request) throw notFound();
    await this.prisma.$transaction(async (tx) => {
      await resolveRequest(tx, id, 'DISCARDED', user.id);
      await this.log(tx, request, user, origin, 'copy_request_discarded');
    });
  }

  /** In the transaction of the change; never the reason (criterion 8). */
  private log(
    tx: Tx,
    request: CopyRequest,
    user: SessionUser,
    origin: RequestOrigin,
    action: string,
  ): Promise<void> {
    return this.activityLog.record(
      {
        ...actorOf(user, origin),
        ...targetOf(request),
        action,
        outcome: 'success',
      },
      tx,
    );
  }

  private logDenied(
    request: CopyRequest | null,
    user: SessionUser,
    origin: RequestOrigin,
    action: string,
  ): Promise<void> {
    return this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      ...targetOf(request),
      action,
      outcome: 'denied',
    });
  }

  /** The request is already saved: a mail that fails doesn't undo it (11). */
  private async notify(request: CopyRequest): Promise<void> {
    try {
      const directors = await this.prisma.user.findMany({
        where: {
          status: 'ACTIVE',
          roles: {
            some: {
              role: {
                active: true,
                permissions: { some: { permission: 'RECORDS_COPY_ISSUE' } },
              },
            },
          },
        },
        select: { email: true, person: true },
      });
      const front = this.config.get('FRONTEND_URL', { infer: true });
      const sent = await Promise.allSettled(
        directors.map((d) =>
          this.mail.send(
            copyRequestEmail({
              to: d.email,
              firstName: shownFirstName(d.person),
              dueAt: dueAt(request.createdAt),
              link: new URL(
                `/clinical-records/${request.clinicalRecordId}`,
                front,
              ).toString(),
              logoUrl: new URL('/images/logo-edin.png', front).toString(),
            }),
          ),
        ),
      );
      const failed = sent.filter((s) => s.status === 'rejected').length;
      if (failed > 0) this.mailFailed(request, `${failed} of ${sent.length}`);
    } catch {
      this.mailFailed(request, 'all');
    }
  }

  private mailFailed(request: CopyRequest, which: string): void {
    this.logger.error(
      `Could not email Dirección about copy request ${request.id} (${which})`,
    );
  }
}

const targetOf = (request: CopyRequest | null) => ({
  entity: 'copy_request',
  entityId: request?.id,
  patientId: request?.patientId,
  clinicalRecordId: request?.clinicalRecordId,
});

/** 409 if someone cancelled, discarded or answered it first. */
export async function resolveRequest(
  tx: Tx,
  id: string,
  status: 'ISSUED' | 'CANCELLED' | 'DISCARDED',
  userId: string,
  resolvedAt = new Date(),
): Promise<void> {
  const { count } = await tx.copyRequest.updateMany({
    where: { id, status: 'PENDING' },
    data: { status, resolvedAt, resolvedById: userId },
  });
  if (count === 0) throw conflict('COPY_REQUEST_CHANGED');
}

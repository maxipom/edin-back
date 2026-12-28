import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  actorOf,
  conflict,
  notFound,
  recordForbidden,
} from '../clinical-records/clinical-access.js';
import { centerDay } from '../clinical-records/clinical-dates.js';
import type { Tx } from '../clinical-records/record-access.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type SignerView,
  SigningService,
} from '../signatures/signing.service.js';
import type { IssueCopyInput } from './copies.schemas.js';
import { CopyDocumentService } from './copy-document.service.js';
import { copyPdf } from './copy-pdf.js';
import { issuesCopies } from './copy-request.js';
import { resolveRequest } from './copy-requests.service.js';

/** "Exportar historia clínica" (HU-29): the authenticated copy of one. */
@Injectable()
export class CopiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly document: CopyDocumentService,
    private readonly signing: SigningService,
    private readonly activityLog: ActivityLogService,
  ) {}

  async signer(
    recordId: string,
    session: ValidSession,
    origin: RequestOrigin,
  ): Promise<SignerView> {
    await this.authorize(recordId, session.user, origin);
    return this.signing.signer(session, 'copies');
  }

  /**
   * Makes the PDF, signs its hash and gives it back: the file isn't kept
   * (criterion 10). It's drawn before the transaction, which stays short;
   * the signature, the copy, the request it answers and the activity log
   * are saved together or not at all.
   */
  async issue(
    recordId: string,
    input: IssueCopyInput,
    session: ValidSession,
    origin: RequestOrigin,
  ): Promise<{ file: Buffer; fileName: string }> {
    const { user } = session;
    const { patientId } = await this.authorize(recordId, user, origin);
    // Before asking for the password: this copy can't be made.
    await this.requireSameRequest(this.prisma, recordId, input.copyRequestId);
    const proof = await this.signing.verify(session, input.password, origin);

    const { name, role, licenseNumber } = await this.signing.signer(
      session,
      'copies',
    );
    const patient = await this.document.dossier(recordId);
    const number = await this.nextNumber();
    const issuedAt = new Date();
    const day = centerDay(issuedAt);
    const { file, pages } = await copyPdf(patient, {
      code: copyCode(day, number),
      requester: input.requester,
      reason: input.reason,
      signature: {
        signerName: name,
        signerRole: role,
        licenseNumber,
        signedAt: issuedAt,
      },
    });
    const sha256 = createHash('sha256').update(file).digest('hex');

    await this.prisma.$transaction(async (tx) => {
      // A new request takes this row too, so it waits for this copy: none can
      // come in between the check and the commit.
      await tx.$queryRaw`SELECT id FROM clinical_record WHERE id = ${recordId}::uuid FOR UPDATE`;
      await this.requireSameRequest(tx, recordId, input.copyRequestId);
      const signature = await this.signing.sign(
        tx,
        session,
        'copies',
        proof,
        sha256,
        origin,
        issuedAt,
      );
      const copy = await tx.issuedCopy.create({
        data: {
          number,
          patientId,
          clinicalRecordId: recordId,
          copyRequestId: input.copyRequestId,
          requester: input.requester,
          reason: input.reason,
          authorizationSeen: input.authorizationSeen,
          pages,
          sha256,
          signatureId: signature.id,
          issuedAt,
        },
      });
      if (input.copyRequestId) {
        await resolveRequest(
          tx,
          input.copyRequestId,
          'ISSUED',
          user.id,
          issuedAt,
        );
      }
      await this.activityLog.record(
        {
          ...actorOf(user, origin),
          action: 'copy_issued',
          entity: 'issued_copy',
          entityId: copy.id,
          patientId,
          clinicalRecordId: recordId,
          outcome: 'success',
          details: copyCode(day, number),
        },
        tx,
      );
    });
    return {
      file,
      fileName: `Historia clínica - ${patient.sortName} - ${patient.record.area} - ${day}.pdf`,
    };
  }

  /**
   * The pending request has to be the one they saw. Otherwise someone sent
   * it, cancelled it or answered it meanwhile, and the copy would close (or
   * leave open) the wrong one.
   */
  private async requireSameRequest(
    db: Pick<Tx, 'copyRequest'>,
    recordId: string,
    seen: string | null,
  ): Promise<void> {
    const pending = await db.copyRequest.findFirst({
      where: { clinicalRecordId: recordId, status: 'PENDING' },
      select: { id: true },
    });
    if ((pending?.id ?? null) !== seen) throw conflict('COPY_REQUEST_CHANGED');
  }

  /** Taken before the PDF, which prints it. One that fails leaves a gap. */
  private async nextNumber(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT nextval(pg_get_serial_sequence('issued_copy', 'number'))::int AS n`;
    return row!.n;
  }

  private async authorize(
    recordId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<{ patientId: string }> {
    const record = await this.prisma.clinicalRecord.findUnique({
      where: { id: recordId },
      select: { id: true, patientId: true },
    });
    if (record && issuesCopies(user)) return record;
    await this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action: 'copy_issued',
      entity: 'clinical_record',
      entityId: record?.id,
      patientId: record?.patientId,
      clinicalRecordId: record?.id,
      outcome: 'denied',
    });
    throw issuesCopies(user) ? notFound() : recordForbidden();
  }
}

/** "HC-2026-0014", with the year it was issued. */
export const copyCode = (day: string, number: number) =>
  `HC-${day.slice(0, 4)}-${String(number).padStart(4, '0')}`;

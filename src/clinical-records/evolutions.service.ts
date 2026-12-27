import { BadRequestException, Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import type { ValidSession } from '../auth/sessions.service.js';
import {
  type SignAs,
  type SignerView,
  SigningService,
} from '../signatures/signing.service.js';
import { actorOf, conflict, manages, treats } from './clinical-access.js';
import { isoDay } from './clinical-dates.js';
import type { SignDraftInput } from './clinical-records.schemas.js';
import { DraftsService } from './drafts.service.js';
import { evolutionHash } from './evolution-content.js';
import {
  type Attempt,
  RecordAccessService,
  type RecordRow,
  requireOpen,
  type Tx,
} from './record-access.service.js';

/** Signs evolutions (HU-26). */
@Injectable()
export class EvolutionsService {
  constructor(
    private readonly access: RecordAccessService,
    private readonly drafts: DraftsService,
    private readonly signing: SigningService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /** How they would sign in this record right now. */
  async signer(
    recordId: string,
    session: ValidSession,
    origin: RequestOrigin,
  ): Promise<SignerView> {
    const record = await this.access.authorize(
      recordId,
      { user: session.user, origin, action: 'signer_viewed' },
      (r) => mayWrite(session.user, r),
    );
    return this.signing.signer(session, signsAs(session.user, record));
  }

  /**
   * Signs the draft exactly as it was on screen: `version` is the one they
   * were looking at (criterion 11). The signature, the evolution and the
   * activity log are saved together or not at all (criterion 7).
   */
  async sign(
    recordId: string,
    draftId: string,
    input: SignDraftInput,
    session: ValidSession,
    origin: RequestOrigin,
  ): Promise<void> {
    const { user } = session;
    const attempt = { user, origin, action: 'evolution_signed' };
    const allowed = (r: RecordRow) => treats(user, r);
    // Before the password: a try on someone else's record isn't one.
    requireOpen(await this.access.authorize(recordId, attempt, allowed));
    const proof = await this.signing.verify(session, input.password, origin);

    await this.access.change(recordId, attempt, allowed, async (tx, record) => {
      const draft = await this.drafts.find(tx, recordId, draftId, user);
      if (!draft) {
        // A second click, or a retry after a lost answer: signed once,
        // and it's what they asked for (criterion 10).
        const signed = await tx.evolution.count({
          where: {
            id: draftId,
            clinicalRecordId: recordId,
            authorId: user.id,
            signatureId: { not: null },
            version: input.version,
          },
        });
        if (signed > 0) return;
        throw conflict('DRAFT_CHANGED');
      }
      requireOpen(record);
      if (draft.version !== input.version) throw conflict('DRAFT_CHANGED');
      if (draft.sections.every((s) => s.text.trim() === '')) {
        throw new BadRequestException({
          statusCode: 400,
          code: 'VALIDATION',
          fields: { texts: 'REQUIRED' },
        });
      }
      const signature = await this.signing.sign(
        tx,
        session,
        'therapist',
        proof,
        evolutionHash({ ...draft, sessionDate: isoDay(draft.sessionDate) }),
        origin,
      );
      await tx.evolution.update({
        where: { id: draft.id },
        data: { signatureId: signature.id },
      });
      await this.logSigned(tx, record, attempt, 'evolution', draft.id);
    });
  }

  /** In the signature's transaction: without the log there's no signature. */
  private logSigned(
    tx: Tx,
    record: RecordRow,
    { user, origin, action }: Attempt,
    entity: string,
    entityId: string,
  ): Promise<void> {
    return this.activityLog.record(
      {
        ...actorOf(user, origin),
        action,
        entity,
        entityId,
        patientId: record.patientId,
        clinicalRecordId: record.id,
        outcome: 'success',
      },
      tx,
    );
  }
}

const mayWrite = (user: SessionUser, record: RecordRow): boolean =>
  treats(user, record) || (record.closedAt !== null && manages(user));

/** In what capacity, for someone mayWrite() let in. */
function signsAs(user: SessionUser, record: RecordRow): SignAs {
  if (record.closedAt === null) return 'therapist';
  // Their therapist can't write any more: 409, not 403 (criterion 11).
  if (!manages(user)) throw conflict('RECORD_CLOSED');
  return 'direction';
}

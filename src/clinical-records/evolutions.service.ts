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
import {
  actorOf,
  conflict,
  manages,
  notFound,
  treats,
} from './clinical-access.js';
import { isoDay } from './clinical-dates.js';
import {
  type ClarificationNoteView,
  signatureSelect,
  toNoteView,
} from './clinical-records.service.js';
import type {
  NewNoteInput,
  SignDraftInput,
} from './clinical-records.schemas.js';
import { DraftsService } from './drafts.service.js';
import { evolutionHash, noteHash } from './evolution-content.js';
import {
  type Attempt,
  RecordAccessService,
  type RecordRow,
  requireOpen,
  type Tx,
} from './record-access.service.js';

/** Signs evolutions (HU-26) and their clarification notes (HU-27). */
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

  /**
   * "+ Agregar nota aclaratoria" (HU-27): signed as it's created, never a
   * draft. While the record is open, the treating therapist; once closed,
   * only Dirección, who signs as such (criterion 11).
   */
  async addNote(
    recordId: string,
    evolutionId: string,
    input: NewNoteInput,
    session: ValidSession,
    origin: RequestOrigin,
  ): Promise<ClarificationNoteView> {
    const { user } = session;
    const attempt = { user, origin, action: 'clarification_note_signed' };
    const allowed = (r: RecordRow) => mayWrite(user, r);
    signsAs(user, await this.access.authorize(recordId, attempt, allowed));
    const proof = await this.signing.verify(session, input.password, origin);

    return this.access.change(
      recordId,
      attempt,
      allowed,
      async (tx, record) => {
        const evolution = await tx.evolution.findFirst({
          where: {
            id: evolutionId,
            clinicalRecordId: recordId,
            signatureId: { not: null },
          },
          select: { signature: { select: { signerRole: true } } },
        });
        if (!evolution) throw notFound();
        const evolutionRole = evolution.signature!.signerRole;
        const include = { signature: { select: signatureSelect } } as const;

        const existing = await tx.clarificationNote.findUnique({
          where: { id: input.id },
          include: {
            signature: { select: { ...signatureSelect, signerId: true } },
          },
        });
        if (existing) {
          // The same note sent again, as in sign().
          const same =
            existing.evolutionId === evolutionId &&
            existing.text === input.text &&
            existing.signature.signerId === user.personId;
          if (same) return toNoteView(existing, evolutionRole);
          throw conflict('NOTE_EXISTS');
        }

        const signature = await this.signing.sign(
          tx,
          session,
          signsAs(user, record),
          proof,
          noteHash({ id: input.id, evolutionId, text: input.text }),
          origin,
        );
        const note = await tx.clarificationNote.create({
          data: {
            id: input.id,
            evolutionId,
            text: input.text,
            signatureId: signature.id,
            createdAt: signature.signedAt,
          },
          include,
        });
        await this.logSigned(
          tx,
          record,
          attempt,
          'clarification_note',
          note.id,
        );
        return toNoteView(note, evolutionRole);
      },
    );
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

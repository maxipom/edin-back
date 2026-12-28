import { Injectable } from '@nestjs/common';
import type { RequestOrigin } from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import { shownFirstName } from '../common/person-name.js';
import type {
  DiagnosisStatus,
  Evolution,
  EvolutionFormat,
  EvolutionSection,
  SessionModality,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { conflict, treats } from './clinical-access.js';
import { centerDay, isoDay } from './clinical-dates.js';
import type {
  NewDraftInput,
  SaveDraftInput,
} from './clinical-records.schemas.js';
import { EVOLUTION_SECTIONS } from './evolution-content.js';
import {
  type Attempt,
  RecordAccessService,
  type RecordRow,
  requireOpen,
  type Tx,
} from './record-access.service.js';

/** What the sheet needs after a save. */
export interface SavedDraft {
  id: string;
  version: number;
  /** "Borrador guardado · [hora]". */
  savedAt: string;
}

export interface Draft extends SavedDraft {
  format: EvolutionFormat;
  sessionDate: string;
  modality: SessionModality;
  /** Markdown, in the order of the template; the empty ones too. */
  texts: string[];
}

/** GET /clinical-records/:id/drafts/current: the "Nueva evolución" sheet. */
export interface EvolutionSheet {
  patient: {
    id: string;
    firstName: string;
    lastName: string;
    pronouns: string | null;
  };
  area: string;
  diagnosis: { status: DiagnosisStatus; text: string } | null;
  /** The center's day: the default session date, and the latest allowed. */
  today: string;
  /** Defaults of a new sheet (criteria 2 and 5). */
  suggestedFormat: EvolutionFormat;
  suggestedModality: SessionModality;
  /** Titles of each template, in order. */
  sections: Record<EvolutionFormat, readonly string[]>;
  draft: Draft | null;
}

type DraftRow = Evolution & { sections: EvolutionSection[] };

const DRAFT = { signatureId: null, discardedAt: null } as const;
const withSections = {
  sections: { orderBy: { position: 'asc' } },
} as const;

/** The draft of an evolution (HU-25): only its author ever sees it. */
@Injectable()
export class DraftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: RecordAccessService,
  ) {}

  async sheet(
    recordId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<EvolutionSheet> {
    const attempt = { user, origin, action: 'evolution_draft_opened' };
    const row = await this.access.authorize(recordId, attempt, (r) =>
      treats(user, r),
    );
    requireOpen(row);
    const [record, suggestedFormat, last, draft] = await Promise.all([
      this.prisma.clinicalRecord.findUniqueOrThrow({
        where: { id: recordId },
        select: {
          area: { select: { name: true } },
          patient: { select: { id: true, person: true } },
          diagnoses: {
            orderBy: { recordedAt: 'desc' },
            take: 1,
            select: { status: true, text: true },
          },
        },
      }),
      this.suggestedFormat(recordId, user.id),
      this.prisma.evolution.findFirst({
        where: { clinicalRecordId: recordId, signatureId: { not: null } },
        orderBy: [{ sessionDate: 'desc' }, { createdAt: 'desc' }],
        select: { modality: true },
      }),
      this.prisma.evolution.findFirst({
        where: { clinicalRecordId: recordId, authorId: user.id, ...DRAFT },
        include: withSections,
      }),
    ]);
    const { person } = record.patient;
    return {
      patient: {
        id: record.patient.id,
        firstName: shownFirstName(person),
        lastName: person.lastName,
        pronouns: person.pronouns,
      },
      area: record.area.name,
      diagnosis: record.diagnoses[0] ?? null,
      today: centerDay(new Date()),
      suggestedFormat,
      suggestedModality: last?.modality ?? 'IN_PERSON',
      sections: EVOLUTION_SECTIONS,
      draft: draft ? toDraft(draft) : null,
    };
  }

  /** For the notice on the record page (criterion 3). */
  async current(
    recordId: string,
    userId: string,
  ): Promise<{ id: string; sessionDate: string } | null> {
    const draft = await this.prisma.evolution.findFirst({
      where: { clinicalRecordId: recordId, authorId: userId, ...DRAFT },
      select: { id: true, sessionDate: true },
    });
    return draft && { id: draft.id, sessionDate: isoDay(draft.sessionDate) };
  }

  /** The last one they used in this record; at first, Integrativo (criterion 2). */
  async suggestedFormat(
    recordId: string,
    userId: string,
  ): Promise<EvolutionFormat> {
    const last = await this.prisma.evolution.findFirst({
      where: {
        clinicalRecordId: recordId,
        authorId: userId,
        signatureId: { not: null },
      },
      orderBy: { createdAt: 'desc' },
      select: { format: true },
    });
    return last?.format ?? 'INTEGRATIVE';
  }

  /** The first text written creates the draft (criterion 3). */
  create(
    recordId: string,
    input: NewDraftInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<SavedDraft> {
    const attempt = { user, origin, action: 'evolution_draft_saved' };
    return this.write(recordId, attempt, async (tx) => {
      const existing = await tx.evolution.findFirst({
        where: { clinicalRecordId: recordId, ...DRAFT },
        include: withSections,
      });
      if (existing) {
        // The same save again, because its answer got lost on the way.
        if (existing.authorId === user.id && sameContent(existing, input)) {
          return toSaved(existing);
        }
        // Written in another tab in the meantime (criterion 13).
        throw conflict('DRAFT_CHANGED');
      }
      return toSaved(
        await createRow(
          tx,
          recordId,
          user,
          input,
          new Date(centerDay(new Date())),
        ),
      );
    });
  }

  /**
   * Saves the sheet over the version it was written on. If the draft moved
   * on in another tab or device, nothing is overwritten: 409 DRAFT_CHANGED
   * (criterion 13).
   */
  save(
    recordId: string,
    draftId: string,
    input: SaveDraftInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<SavedDraft> {
    const attempt = { user, origin, action: 'evolution_draft_saved' };
    return this.write(recordId, attempt, async (tx) => {
      const draft = await this.find(tx, recordId, draftId, user);
      if (!draft) throw conflict('DRAFT_CHANGED');
      if (draft.version !== input.version) {
        if (draft.version === input.version + 1 && sameContent(draft, input)) {
          return toSaved(draft); // as in create()
        }
        throw conflict('DRAFT_CHANGED');
      }
      // Another template has other sections, and rows are never deleted
      // (ADR-005): the draft gives way to a new one, with its own id. The
      // screen only allows it with the sheet empty.
      if (draft.format !== input.format) {
        await tx.evolution.update({
          where: { id: draftId },
          data: { discardedAt: new Date() },
        });
        return toSaved(
          await createRow(tx, recordId, user, input, draft.sessionDate),
        );
      }
      const rows = sectionRows(input);
      for (const { position, title, text } of rows) {
        await tx.evolutionSection.upsert({
          where: { evolutionId_position: { evolutionId: draftId, position } },
          create: { evolutionId: draftId, position, title, text },
          update: { title, text },
        });
      }
      const saved = await tx.evolution.update({
        where: { id: draftId },
        data: {
          modality: input.modality,
          ...(input.sessionDate
            ? { sessionDate: new Date(input.sessionDate) }
            : {}),
          version: { increment: 1 },
        },
      });
      return toSaved(saved);
    });
  }

  /** "Descartar borrador" (criterion 3): soft delete, logged without the text. */
  async discard(
    recordId: string,
    draftId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const attempt = { user, origin, action: 'evolution_draft_discarded' };
    const discarded = await this.write(
      recordId,
      attempt,
      async (tx, record) => {
        const { count } = await tx.evolution.updateMany({
          where: {
            id: draftId,
            clinicalRecordId: recordId,
            authorId: user.id,
            ...DRAFT,
          },
          data: { discardedAt: new Date() },
        });
        if (count > 0) return record;
        // Discarded already, in another tab: it's what they asked for.
        const gone = await tx.evolution.count({
          where: {
            id: draftId,
            clinicalRecordId: recordId,
            authorId: user.id,
            discardedAt: { not: null },
          },
        });
        if (gone === 0) throw conflict('DRAFT_CHANGED');
        return null;
      },
    );
    if (discarded) await this.access.log(discarded, attempt, 'success');
  }

  /** Their draft, still unsigned and not discarded. */
  find(
    tx: Tx,
    recordId: string,
    draftId: string,
    user: SessionUser,
  ): Promise<DraftRow | null> {
    return tx.evolution.findFirst({
      where: {
        id: draftId,
        clinicalRecordId: recordId,
        authorId: user.id,
        ...DRAFT,
      },
      include: withSections,
    });
  }

  /** Only the treating therapist, only with the record open (criterion 1). */
  private write<T>(
    recordId: string,
    attempt: Attempt,
    run: (tx: Tx, record: RecordRow) => Promise<T>,
  ): Promise<T> {
    return this.access.change(
      recordId,
      attempt,
      (r) => treats(attempt.user, r),
      (tx, record) => {
        requireOpen(record);
        return run(tx, record);
      },
    );
  }
}

function createRow(
  tx: Tx,
  recordId: string,
  user: SessionUser,
  input: NewDraftInput,
  /** When the sheet's date is empty or wrong. */
  fallbackDate: Date,
): Promise<Evolution> {
  return tx.evolution.create({
    data: {
      clinicalRecordId: recordId,
      authorId: user.id,
      format: input.format,
      modality: input.modality,
      sessionDate: input.sessionDate
        ? new Date(input.sessionDate)
        : fallbackDate,
      sections: { create: sectionRows(input) },
    },
  });
}

function sectionRows(input: { format: EvolutionFormat; texts: string[] }) {
  return EVOLUTION_SECTIONS[input.format].map((title, position) => ({
    position,
    title,
    text: input.texts[position] ?? '',
  }));
}

function sameContent(draft: DraftRow, input: NewDraftInput): boolean {
  return (
    draft.format === input.format &&
    draft.modality === input.modality &&
    (!input.sessionDate || isoDay(draft.sessionDate) === input.sessionDate) &&
    draft.sections.length === input.texts.length &&
    draft.sections.every((s, i) => s.text === input.texts[i])
  );
}

const toSaved = (e: Evolution): SavedDraft => ({
  id: e.id,
  version: e.version,
  savedAt: e.updatedAt.toISOString(),
});

const toDraft = (e: DraftRow): Draft => ({
  ...toSaved(e),
  format: e.format,
  sessionDate: isoDay(e.sessionDate),
  modality: e.modality,
  texts: e.sections.map((s) => s.text),
});

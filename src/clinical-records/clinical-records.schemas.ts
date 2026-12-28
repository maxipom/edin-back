import { z } from 'zod';
import {
  DiagnosisStatus,
  EvolutionFormat,
  SessionModality,
} from '../generated/prisma/enums.js';
import { centerDay } from './clinical-dates.js';
import { EVOLUTION_SECTIONS } from './evolution-content.js';

export { fieldValidationPipe } from '../common/field-validation.pipe.js';

/**
 * Longest evolution, all its sections together: some 25 pages. Keeps the
 * request under the 100 KB that Express accepts.
 */
export const MAX_EVOLUTION_LENGTH = 50_000;

/** PostgreSQL can't store the NUL character: pasted text may bring one. */
const cleanText = z
  .string({ error: 'INVALID' })
  .transform((text) => text.replaceAll('\u0000', ''));

/**
 * A calendar day that isn't after today, in the center's time. Nor before
 * 2000: a half-typed year ("0026") is a valid date for the browser.
 */
const sessionDate = z.iso
  .date('INVALID')
  .refine((day) => day >= '2000-01-01', 'INVALID')
  .refine((day) => day <= centerDay(new Date()), 'FUTURE');

const draftFields = {
  format: z.enum(EvolutionFormat, 'INVALID'),
  modality: z.enum(SessionModality, 'INVALID'),
  /**
   * Left out while the field is empty or wrong on screen: the texts are
   * saved anyway and the date stays as it was (today in a new draft).
   */
  sessionDate: sessionDate.optional(),
  /** Markdown of each section, in the order of the template. */
  texts: z
    .array(cleanText)
    .refine(
      (texts) =>
        texts.reduce((n, t) => n + t.length, 0) <= MAX_EVOLUTION_LENGTH,
      'TOO_LONG',
    ),
};

const oneTextPerSection = (d: {
  format: EvolutionFormat;
  texts: string[];
}): boolean => d.texts.length === EVOLUTION_SECTIONS[d.format].length;
const sectionsIssue = { path: ['texts'], error: 'INVALID' };

/** Body of POST /clinical-records/:id/drafts (HU-25). */
export const newDraftSchema = z
  .object(draftFields)
  .refine(oneTextPerSection, sectionsIssue)
  .refine((d) => d.texts.some((t) => t.trim() !== ''), {
    path: ['texts'],
    error: 'REQUIRED',
  });
export type NewDraftInput = z.infer<typeof newDraftSchema>;

/** Body of PATCH …/drafts/:draftId: the whole sheet, over `version`. */
export const saveDraftSchema = z
  .object({ ...draftFields, version: z.int('INVALID').positive('INVALID') })
  .refine(oneTextPerSection, sectionsIssue);
export type SaveDraftInput = z.infer<typeof saveDraftSchema>;

/**
 * Asked for only when the session came in with Google and hasn't typed it
 * yet (HU-26, criterion 9). Whether it's missing is SigningService's call.
 */
export const password = z.string({ error: 'INVALID' }).optional();

/** Body of POST …/drafts/:draftId/sign: signs that version, no other. */
export const signDraftSchema = z.object({
  version: z.int('INVALID').positive('INVALID'),
  password,
});
export type SignDraftInput = z.infer<typeof signDraftSchema>;

export const MAX_NOTE_LENGTH = 10_000;

/** Body of POST …/evolutions/:evolutionId/notes (HU-27). */
export const newNoteSchema = z.object({
  /** Made by the browser: sending the same note twice signs it once. */
  id: z.uuid('INVALID'),
  /** Plain text. */
  text: cleanText.pipe(
    z.string().trim().min(1, 'REQUIRED').max(MAX_NOTE_LENGTH, 'TOO_LONG'),
  ),
  password,
});
export type NewNoteInput = z.infer<typeof newNoteSchema>;

/** Free text of one or two lines: a diagnosis, a closing reason. */
export const shortText = cleanText.pipe(
  z.string().trim().min(1, 'REQUIRED').max(300, 'TOO_LONG'),
);

/** Body of POST /clinical-records/:id/diagnoses (HU-60). */
export const diagnosisSchema = z.object({
  status: z.enum(DiagnosisStatus, 'REQUIRED'),
  text: shortText,
  /** "Corregir": the one in force, if it was loaded wrong. */
  correctsId: z.uuid('INVALID').optional(),
});
export type DiagnosisInput = z.infer<typeof diagnosisSchema>;

/** Body of POST /clinical-records/:id/close (HU-23). */
export const closeSchema = z.object({ reason: shortText });
export type CloseInput = z.infer<typeof closeSchema>;

/** Body of POST /clinical-records/:id/accesses (HU-30). */
export const accessSchema = z.object({ therapistId: z.uuid('REQUIRED') });
export type AccessInput = z.infer<typeof accessSchema>;

/** Body of POST /patients/:id/clinical-records (HU-57). */
export const openRecordSchema = z.object({
  areaId: z.uuid('REQUIRED'),
  therapistId: z.uuid('REQUIRED'),
});
export type OpenRecordInput = z.infer<typeof openRecordSchema>;

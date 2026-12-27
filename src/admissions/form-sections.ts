import { BadRequestException } from '@nestjs/common';
import { conflict, notFound } from '../clinical-records/clinical-access.js';
import { nameKey } from '../common/name-key.js';
import type {
  QuestionField,
  QuestionGroup,
  QuestionType,
} from '../generated/prisma/client.js';
import type { FullAdmission, Tx } from './admission-access.service.js';
import {
  type AnswerValue,
  Answers,
  MAX_ENTRIES,
  type Question,
  readValue,
  type Section,
  type SectionStatus,
  statusOf,
} from './admission-form.js';
import type {
  NewSectionInput,
  SaveSectionInput,
} from './admissions.schemas.js';

/**
 * The sections of one person's form, as the screens show and edit them: in
 * the admission (HU-14) and, later, in the patient's page (HU-16).
 */

export interface QuestionItem {
  id: string;
  label: string;
  help: string | null;
  type: QuestionType;
  required: boolean;
  field: QuestionField | null;
  group: QuestionGroup | null;
  /** "Solo Dirección puede cambiar este dato." (HU-16, criterion 7). */
  locked: boolean;
}

export interface SectionItem {
  id: string;
  title: string;
  indexTitle: string;
  required: boolean;
  /** "Agregada para esta persona" (HU-16, criterion 6). */
  added: boolean;
  /** "Quitar sección": added, and still blank. */
  canRemove: boolean;
  status: SectionStatus;
  questions: QuestionItem[];
  /** Only the ones with a value. */
  answers: { questionId: string; entry: number; value: string }[];
}

/**
 * The template's sections and then the added ones: as they are now while
 * the admission goes on, or the photo of when a therapist was assigned.
 */
export function sectionsOf(
  admission: Pick<FullAdmission, 'assignedAt' | 'template' | 'addedSections'>,
): Section[] {
  const { assignedAt: photo } = admission;
  const added = admission.addedSections.filter((s) =>
    photo
      ? s.createdAt <= photo && (!s.removedAt || s.removedAt > photo)
      : !s.removedAt,
  );
  return [...admission.template.sections, ...added];
}

export const isAdded = (section: Section) => section.admissionId !== null;

/** Nothing written in it: an added one can still be removed. */
export const isBlank = (section: Section, answers: Answers) =>
  statusOf(section, answers).state === 'EMPTY';

export function sectionItem(
  section: Section,
  answers: Answers,
  can: { edit: boolean; locked?: (question: Question) => boolean },
): SectionItem {
  return {
    id: section.id,
    title: section.title,
    indexTitle: section.indexTitle ?? section.title,
    required: section.required,
    added: isAdded(section),
    canRemove: can.edit && isAdded(section) && isBlank(section, answers),
    status: statusOf(section, answers),
    questions: section.questions.map((q) => ({
      id: q.id,
      label: q.label,
      help: q.help,
      type: q.type,
      required: q.required,
      field: q.field,
      group: q.group,
      locked: can.locked?.(q) ?? false,
    })),
    answers: section.questions.flatMap((q) =>
      Array.from(
        { length: q.group ? MAX_ENTRIES[q.group] : 1 },
        (_, entry) => ({
          questionId: q.id,
          entry,
          value: answers.get(q.id, entry),
        }),
      ).filter(
        (a): a is { questionId: string; entry: number; value: string } =>
          a.value !== null,
      ),
    ),
  };
}

export const invalid = (fields: Record<string, string>) =>
  new BadRequestException({ statusCode: 400, code: 'VALIDATION', fields });

/**
 * The values as they're stored. 400 if one can't be, with the code of each:
 * { fields: { "<questionId>:<entry>": "INVALID" } }.
 */
export function readSection(
  section: Section,
  input: Pick<SaveSectionInput, 'answers'>,
): AnswerValue[] {
  const problems: Record<string, string> = {};
  const values = new Map<string, AnswerValue>();
  for (const { questionId, entry, value: raw } of input.answers) {
    const key = Answers.key(questionId, entry);
    const question = section.questions.find((q) => q.id === questionId);
    const entries = question?.group ? MAX_ENTRIES[question.group] : 1;
    if (!question || entry >= entries) {
      problems[key] = 'INVALID';
      continue;
    }
    const { value, problem } = readValue(question, raw);
    if (problem) problems[key] = problem;
    values.set(key, { questionId, entry, value });
  }
  if (Object.keys(problems).length > 0) throw invalid(problems);
  return [...values.values()];
}

/**
 * "+ Agregar sección" (HU-16, criteria 4 to 6): last, optional, and only in
 * this person's form. `shown` are the sections they see: a name that's only
 * taken by one they can't see isn't refused, because the error would tell.
 */
export async function addSection(
  tx: Tx,
  admission: FullAdmission,
  shown: readonly Section[],
  input: NewSectionInput,
  userId: string,
): Promise<void> {
  const key = nameKey(input.title);
  const others = [...admission.template.sections, ...shown];
  if (others.some((s) => nameKey(s.title) === key)) {
    throw conflict('SECTION_NAME_TAKEN');
  }
  const last = Math.max(0, ...admission.addedSections.map((s) => s.position));
  await tx.formSection.create({
    data: {
      admissionId: admission.id,
      position: last + 1,
      title: input.title,
      createdById: userId,
      // The app's clock, as `assignedAt`: they're compared.
      createdAt: new Date(),
      questions: {
        create: input.questions.map((q, position) => ({
          position: position + 1,
          label: q.label,
          type: q.type,
        })),
      },
    },
  });
}

/** "Quitar sección" (HU-16, criterion 6): soft, and only while blank. */
export async function removeSection(
  tx: Tx,
  shown: readonly Section[],
  sectionId: string,
  answers: Answers,
  userId: string,
): Promise<Section> {
  const section = shown.find((s) => s.id === sectionId && isAdded(s));
  if (!section) throw notFound();
  if (!isBlank(section, answers)) throw conflict('SECTION_NOT_EMPTY');
  await tx.formSection.update({
    where: { id: sectionId },
    data: { removedAt: new Date(), removedById: userId },
  });
  return section;
}

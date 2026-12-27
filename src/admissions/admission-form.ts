import { z } from 'zod';
import { ageOn, centerDay } from '../clinical-records/clinical-dates.js';
import { nameKey } from '../common/name-key.js';
import type {
  Prisma,
  QuestionField,
  QuestionGroup,
} from '../generated/prisma/client.js';

/**
 * The form of an admission (HU-14): what's answered, what's missing and what
 * EDIN takes from it. Only functions over data, no database.
 */

export const FORM_SECTIONS = {
  orderBy: { position: 'asc' },
  include: { questions: { orderBy: { position: 'asc' } } },
} satisfies Prisma.FormTemplate$sectionsArgs;

export type Section = Prisma.FormSectionGetPayload<typeof FORM_SECTIONS>;
export type Question = Section['questions'][number];

/** One value the person wrote or emptied (null). */
export interface AnswerValue {
  questionId: string;
  /** Which contact, in a repeated group; 0 for the rest. */
  entry: number;
  value: string | null;
}

/** How many people fit in each repeated group (HU-14, criterion 17). */
export const MAX_ENTRIES: Record<QuestionGroup, number> = {
  EMERGENCY_CONTACT: 3,
  LEGAL_GUARDIAN: 5,
};

/** The answers in force. A question that isn't there is blank. */
export class Answers {
  private readonly values = new Map<string, string>();

  /** `rows`: oldest first, so the latest one of each question stays. */
  constructor(rows: readonly AnswerValue[]) {
    for (const row of rows) this.set(row);
  }

  static key(questionId: string, entry: number): string {
    return `${questionId}:${entry}`;
  }

  get(questionId: string, entry = 0): string | null {
    return this.values.get(Answers.key(questionId, entry)) ?? null;
  }

  set({ questionId, entry, value }: AnswerValue): void {
    const key = Answers.key(questionId, entry);
    if (value === null) this.values.delete(key);
    else this.values.set(key, value);
  }

  /** The people loaded in a group: always the first one, even if blank. */
  entriesOf(questions: readonly Question[], group: QuestionGroup): number[] {
    const own = questions.filter((q) => q.group === group);
    const entries = Array.from({ length: MAX_ENTRIES[group] }, (_, n) => n);
    return entries.filter(
      (n) => n === 0 || own.some((q) => this.get(q.id, n) !== null),
    );
  }
}

/** Each question of the section with each of its entries. */
function slotsOf(section: Section, answers: Answers) {
  return section.questions.flatMap((question) =>
    (question.group
      ? answers.entriesOf(section.questions, question.group)
      : [0]
    ).map((entry) => ({
      question,
      entry,
      // The other contacts only need name and phone (criterion 17).
      required:
        question.required &&
        (entry === 0 || question.field !== 'CONTACT_ADDRESS'),
      value: answers.get(question.id, entry),
    })),
  );
}

/** Chip of a section (HU-14, criterion 6). */
export interface SectionStatus {
  state: 'EMPTY' | 'PARTIAL' | 'COMPLETE';
  /** Required values left: "Faltan [N] datos". 0 in an optional section. */
  missing: number;
}

/**
 * A required section is complete with its required values; an optional one,
 * only with all of them.
 */
export function statusOf(section: Section, answers: Answers): SectionStatus {
  const slots = slotsOf(section, answers);
  const blank = slots.filter((s) => s.value === null);
  const missing = section.required ? blank.filter((s) => s.required).length : 0;
  const pending = section.required ? missing : blank.length;
  if (pending === 0) return { state: 'COMPLETE', missing };
  const started = blank.length < slots.length;
  return { state: started ? 'PARTIAL' : 'EMPTY', missing };
}

/** The first answer to a question the code knows. */
export function valueOf(
  sections: readonly Section[],
  answers: Answers,
  field: QuestionField,
  entry = 0,
): string | null {
  const question = questionOf(sections, field);
  return question ? answers.get(question.id, entry) : null;
}

export function questionOf(
  sections: readonly Section[],
  field: QuestionField,
): Question | undefined {
  return sections.flatMap((s) => s.questions).find((q) => q.field === field);
}

/** Without "Datos judiciales", unless the person has a court case. */
export function shownSections(
  sections: readonly Section[],
  judicial: boolean,
): Section[] {
  return sections.filter((s) => judicial || !s.judicialOnly);
}

/** The columns of Admission that summarize the answers, for the list. */
export function summaryOf(sections: readonly Section[], answers: Answers) {
  const read = (field: QuestionField) => valueOf(sections, answers, field);
  const judicial = read('JUDICIAL') === 'true';
  const shown = shownSections(sections, judicial);
  const done = shown.filter((s) => statusOf(s, answers).state === 'COMPLETE');
  const fullName = read('FULL_NAME') ?? '';
  const preferredName = read('PREFERRED_NAME');
  const birthDate = read('BIRTH_DATE');
  return {
    fullName,
    preferredName,
    searchKey: nameKey(`${fullName} ${preferredName ?? ''}`),
    nationalId: read('NATIONAL_ID'),
    birthDate: birthDate ? new Date(birthDate) : null,
    judicial,
    completedSections: done.length,
    totalSections: shown.length,
    ready: shown.every((s) => !s.required || done.includes(s)),
  };
}

// ── Values ──────────────────────────────────────────────────────────────

const LONGEST: Partial<Record<QuestionField, number>> = {
  // As in "Mi perfil" (HU-55).
  PREFERRED_NAME: 40,
  PRONOUNS: 20,
};

/** Code of a value that can't be saved, or null if it can. */
type Problem = 'INVALID' | 'TOO_LONG' | 'FUTURE' | 'REQUIRED' | null;

const digits = (text: string) => text.replace(/\D/g, '');

/** First and last name: at least two words, as it's split when assigning. */
export const isFullName = (name: string) => /\S\s+\S/.test(name);

/** One line: trimmed, single spaces. */
export const oneLine = (text: string) => text.trim().replace(/\s+/g, ' ');

function problemOf(question: Question, value: string): Problem {
  switch (question.type) {
    case 'YES_NO':
      return value === 'true' || value === 'false' ? null : 'INVALID';
    case 'DATE':
      if (!z.iso.date().safeParse(value).success) return 'INVALID';
      if (value > centerDay(new Date())) return 'FUTURE';
      return value < '1900-01-01' ? 'INVALID' : null;
    default:
  }
  const longest =
    (question.field && LONGEST[question.field]) ??
    (question.type === 'LONG_TEXT' ? 5000 : 200);
  if (value.length > longest) return 'TOO_LONG';
  switch (question.field) {
    case 'FULL_NAME':
      return isFullName(value) ? null : 'REQUIRED';
    case 'NATIONAL_ID':
      return /^\d{7,8}$/.test(value) ? null : 'INVALID';
    case 'EMAIL':
      return z.email().safeParse(value).success ? null : 'INVALID';
    case 'PHONE':
    case 'CONTACT_PHONE':
    case 'GUARDIAN_PHONE':
      // Lenient on purpose: "11 5555-1234 int. 3", "+598…".
      return digits(value).length >= 6 ? null : 'INVALID';
    default:
      return null;
  }
}

/**
 * A value as it's stored, or why it can't be. Blank is always fine (partial
 * saves, HU-14 criterion 8), except the name: the admission needs one.
 */
export function readValue(
  question: Question,
  raw: string | null,
): { value: string | null; problem: Problem } {
  let value = (raw ?? '').replaceAll('\u0000', '').trim();
  if (question.type === 'SHORT_TEXT') value = oneLine(value);
  // "30.123.456" and "30 123 456" are the same DNI.
  if (question.field === 'NATIONAL_ID') value = value.replace(/[.\s]/g, '');
  if (value === '') {
    const problem = question.field === 'FULL_NAME' ? 'REQUIRED' : null;
    return { value: null, problem };
  }
  return { value, problem: problemOf(question, value) };
}

// ── Names ───────────────────────────────────────────────────────────────

/** "de la Cruz", "del Valle": they go with the word that follows. */
const PARTICLES = new Set([
  'da',
  'de',
  'del',
  'di',
  'la',
  'las',
  'los',
  'van',
  'von',
  'y',
]);

/**
 * The form asks for the name in one field and Person has two. The last word
 * is the last name; with four words or more, the last two ("Ana María Gómez
 * Paz"). It can be wrong ("Juan Pérez Gil"): it only changes how the name is
 * sorted, since every screen shows both together.
 */
export function splitFullName(fullName: string): {
  firstName: string;
  lastName: string;
} {
  const words = oneLine(fullName).split(' ');
  // Words with their particles: "Ana", "de la Cruz".
  const units: string[] = [];
  let prefix: string[] = [];
  for (const word of words) {
    prefix.push(word);
    if (PARTICLES.has(word.toLowerCase()) && units.length > 0) continue;
    units.push(prefix.join(' '));
    prefix = [];
  }
  if (prefix.length > 0) units.push(prefix.join(' '));
  const cut = units.length - (units.length >= 4 ? 2 : 1);
  return {
    firstName: units.slice(0, cut).join(' '),
    lastName: units.slice(cut).join(' '),
  };
}

/** "Nombre que se muestra" (HU-56) of someone who isn't a patient yet. */
export function admissionName(admission: {
  fullName: string;
  preferredName: string | null;
}): string {
  return admission.preferredName
    ? `${admission.preferredName} ${splitFullName(admission.fullName).lastName}`
    : admission.fullName;
}

/** Null until the birth date is loaded. */
export function admissionAge(birthDate: Date | null): number | null {
  return (
    birthDate &&
    ageOn(birthDate.toISOString().slice(0, 10), centerDay(new Date()))
  );
}

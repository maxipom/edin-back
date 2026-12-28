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
  include: {
    questions: {
      orderBy: { position: 'asc' },
      include: { options: { orderBy: { position: 'asc' } } },
    },
  },
} satisfies Prisma.FormTemplate$sectionsArgs;

export type Section = Prisma.FormSectionGetPayload<typeof FORM_SECTIONS>;
export type Question = Section['questions'][number];

/** One value the person wrote or emptied (null). */
export interface AnswerValue {
  questionId: string;
  /** Which contact, or which option of a CHOICES; 0 for the rest. */
  entry: number;
  value: string | null;
}

/** How many people fit in each repeated group (HU-14, criterion 17). */
export const MAX_ENTRIES: Record<QuestionGroup, number> = {
  EMERGENCY_CONTACT: 3,
  LEGAL_GUARDIAN: 5,
};

/** How many answers a question can have at once. */
export function entriesIn({ group, type, options }: Question): number {
  if (group) return MAX_ENTRIES[group];
  return type === 'CHOICES' ? options.length : 1;
}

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

/**
 * "Es también el contacto de emergencia" (HU-14, criterion 8): the guardian
 * is the emergency contact, and there's no other one to load.
 */
export const guardianIsContact = (
  sections: readonly Section[],
  answers: Answers,
) => valueOf(sections, answers, 'GUARDIAN_IS_CONTACT') === 'true';

/** Each required question of the section with each of its people. */
function requiredSlots(section: Section, answers: Answers) {
  const noContact = guardianIsContact([section], answers);
  return section.questions
    .filter(
      (q) => q.required && !(noContact && q.group === 'EMERGENCY_CONTACT'),
    )
    .flatMap((question) =>
      (question.group
        ? answers.entriesOf(section.questions, question.group)
        : [0]
      )
        // The other contacts only need name and phone (criterion 17).
        .filter((entry) => entry === 0 || question.field !== 'CONTACT_ADDRESS')
        .map((entry) => ({ question, entry })),
    );
}

/** What the guide of the form shows of a section (HU-14, criterion 5). */
export interface SectionStatus {
  /** Required values left: "Faltan [N]". 0 in an optional section. */
  missing: number;
  /** Something is loaded: "✓" in an optional section. */
  started: boolean;
}

export function statusOf(section: Section, answers: Answers): SectionStatus {
  const missing = section.required
    ? requiredSlots(section, answers).filter(
        (s) => answers.get(s.question.id, s.entry) === null,
      ).length
    : 0;
  const started = section.questions.some((q) =>
    Array.from({ length: entriesIn(q) }).some(
      (_, entry) => answers.get(q.id, entry) !== null,
    ),
  );
  return { missing, started };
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
  const missingValues = shownSections(sections, judicial).reduce(
    (total, section) => total + statusOf(section, answers).missing,
    0,
  );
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
    missingValues,
    ready: missingValues === 0,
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

const isDni = (field: QuestionField | null) =>
  field === 'NATIONAL_ID' || field === 'GUARDIAN_NATIONAL_ID';

const digits = (text: string) => text.replace(/\D/g, '');

/** First and last name: at least two words, as it's split when assigning. */
export const isFullName = (name: string) => /\S\s+\S/.test(name);

/** One line: trimmed, single spaces. */
export const oneLine = (text: string) => text.trim().replace(/\s+/g, ' ');

function problemOf(question: Question, value: string): Problem {
  switch (question.type) {
    case 'YES_NO':
      return value === 'true' || value === 'false' ? null : 'INVALID';
    case 'CHECKBOX':
    case 'CHOICES':
      return value === 'true' ? null : 'INVALID';
    case 'CHOICE':
      return question.options.some((o) => o.label === value) ? null : 'INVALID';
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
    case 'GUARDIAN_NATIONAL_ID':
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
  if (isDni(question.field)) value = value.replace(/[.\s]/g, '');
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

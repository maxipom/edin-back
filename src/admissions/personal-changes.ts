import type { DataChange } from '../activity-log/activity-log.service.js';
import type {
  QuestionField,
  QuestionGroup,
} from '../generated/prisma/client.js';
import type {
  Answers,
  AnswerValue,
  Question,
  Section,
} from './admission-form.js';
import { GROUP_FIELDS, PERSON_FIELDS } from './known-person.js';

/**
 * What the activity log may keep of an answer (HU-32, criteria 5 and 6): who
 * the person is and how to reach them. A new question isn't logged until
 * it's added here: it could be clinical.
 */
const PERSONAL: ReadonlySet<QuestionField | null> = new Set<QuestionField>([
  ...PERSON_FIELDS,
  'NATIONAL_ID',
  ...GROUP_FIELDS.EMERGENCY_CONTACT,
  ...GROUP_FIELDS.LEGAL_GUARDIAN,
]);

const GROUP_LABEL: Record<QuestionGroup, string> = {
  EMERGENCY_CONTACT: 'Contacto de emergencia',
  LEGAL_GUARDIAN: 'Persona a cargo',
};

/** "30123456" → "30.123.456". */
export const dottedDni = (nationalId: string) =>
  nationalId.replace(/\B(?=(\d{3})+$)/g, '.');

/** "2026-12-28" → "28/12/2026". */
export const slashDate = (day: string) => day.split('-').reverse().join('/');

function labelOf({ group, label }: Question, entry: number): string {
  if (!group) return label;
  const which = entry > 0 ? ` ${entry + 1}` : '';
  return `${GROUP_LABEL[group]}${which}, ${label.toLowerCase()}`;
}

function shown({ field }: Question, value: string | null): string | null {
  if (value === null) return null;
  if (field === 'NATIONAL_ID' || field === 'GUARDIAN_NATIONAL_ID') {
    return dottedDni(value);
  }
  return field === 'BIRTH_DATE' ? slashDate(value) : value;
}

/** Before and after of the personal data in `changes`, not saved yet. */
export function personalChanges(
  section: Section,
  answers: Answers,
  changes: readonly AnswerValue[],
): DataChange[] {
  return changes.flatMap(({ questionId, entry, value }) => {
    const question = section.questions.find((q) => q.id === questionId);
    if (!question || !PERSONAL.has(question.field)) return [];
    return [
      {
        label: labelOf(question, entry),
        before: shown(question, answers.get(questionId, entry)),
        after: shown(question, value),
      },
    ];
  });
}

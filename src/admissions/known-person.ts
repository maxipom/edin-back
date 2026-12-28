import { isoDay } from '../clinical-records/clinical-dates.js';
import { shownName } from '../clinical-records/clinical-names.js';
import type {
  QuestionField,
  QuestionGroup,
} from '../generated/prisma/client.js';
import type { Tx } from './admission-access.service.js';
import {
  admissionName,
  type AnswerValue,
  Answers,
  FORM_SECTIONS,
  guardianIsContact,
  MAX_ENTRIES,
  type Section,
  valueOf,
} from './admission-form.js';

/**
 * Someone EDIN already has (HU-62): a patient, or a previous admission that
 * didn't start. Only identification, contact and guardians; what they said
 * in an interview isn't brought.
 */
export interface KnownPerson {
  name: string;
  nationalId: string;
  /** Closed without starting: "Retomar admisión" (criterion 8). */
  previousAdmission: { id: string; admittedOn: string } | null;
}

/** Another admission in progress with that DNI. */
export interface Duplicate {
  admissionId: string;
  name: string;
  admittedOn: string;
}

type Values = Partial<Record<QuestionField, string | null>>;

/** What can be filled from what EDIN has. */
interface KnownData {
  person: Values;
  groups: Record<QuestionGroup, Values[]>;
}

/** Who they are and how to reach them. */
export const PERSON_FIELDS = [
  'FULL_NAME',
  'PREFERRED_NAME',
  'PRONOUNS',
  'BIRTH_DATE',
  'PHONE',
  'EMAIL',
  'HEALTH_INSURANCE',
  'ADDRESS',
  'CITY',
  'PROVINCE',
] as const satisfies QuestionField[];

export const GROUP_FIELDS = {
  EMERGENCY_CONTACT: [
    'CONTACT_NAME',
    'CONTACT_RELATIONSHIP',
    'CONTACT_PHONE',
    'CONTACT_ADDRESS',
  ],
  LEGAL_GUARDIAN: [
    'GUARDIAN_NAME',
    'GUARDIAN_RELATIONSHIP',
    'GUARDIAN_PHONE',
    'GUARDIAN_NATIONAL_ID',
  ],
} as const satisfies Record<QuestionGroup, QuestionField[]>;

export async function findDuplicate(
  tx: Tx,
  nationalId: string,
  admissionId: string,
): Promise<Duplicate | null> {
  const other = await tx.admission.findFirst({
    where: {
      nationalId,
      assignedAt: null,
      closedAt: null,
      id: { not: admissionId },
    },
  });
  return (
    other && {
      admissionId: other.id,
      name: admissionName(other),
      admittedOn: isoDay(other.admittedOn),
    }
  );
}

/** "OSDE 210": the form asks for it in one field. */
export const insuranceLine = (patient: {
  healthInsurance: string | null;
  healthInsurancePlan: string | null;
}): string | null =>
  [patient.healthInsurance, patient.healthInsurancePlan]
    .filter(Boolean)
    .join(' ') || null;

const personWithPatient = (tx: Tx, nationalId: string) =>
  tx.person.findUnique({
    where: { nationalId },
    include: {
      patient: {
        include: {
          contacts: {
            where: { active: true },
            orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
            include: { person: true },
          },
        },
      },
    },
  });

/** The latest one: its data is the freshest. */
const previousAdmission = (tx: Tx, nationalId: string, admissionId: string) =>
  tx.admission.findFirst({
    where: { nationalId, closedAt: { not: null }, id: { not: admissionId } },
    orderBy: { closedAt: 'desc' },
    include: {
      template: { include: { sections: FORM_SECTIONS } },
      answers: { orderBy: { answeredAt: 'asc' } },
    },
  });

export async function findKnownPerson(
  tx: Tx,
  nationalId: string,
  admissionId: string,
): Promise<(KnownPerson & { data: KnownData }) | null> {
  const person = await personWithPatient(tx, nationalId);
  const previous = await previousAdmission(tx, nationalId, admissionId);
  if (!person && !previous) return null;

  const data: KnownData = {
    person: {},
    groups: { EMERGENCY_CONTACT: [], LEGAL_GUARDIAN: [] },
  };
  // The patient's data first; the previous admission fills what it lacks.
  if (person) {
    data.person = {
      FULL_NAME: `${person.firstName} ${person.lastName}`,
      PREFERRED_NAME: person.preferredName,
      PRONOUNS: person.pronouns,
      BIRTH_DATE: person.birthDate && isoDay(person.birthDate),
      PHONE: person.phone,
      EMAIL: person.email,
      HEALTH_INSURANCE: person.patient && insuranceLine(person.patient),
      ADDRESS: person.address,
      CITY: person.city,
      PROVINCE: person.province,
    };
    for (const contact of person.patient?.contacts ?? []) {
      const name = `${contact.person.firstName} ${contact.person.lastName}`;
      const relationship = contact.relationship || null;
      if (contact.isEmergencyContact) {
        data.groups.EMERGENCY_CONTACT.push({
          CONTACT_NAME: name,
          CONTACT_RELATIONSHIP: relationship,
          CONTACT_PHONE: contact.person.phone,
          CONTACT_ADDRESS: contact.person.address,
        });
      }
      if (contact.isLegalGuardian) {
        data.groups.LEGAL_GUARDIAN.push({
          GUARDIAN_NAME: name,
          GUARDIAN_RELATIONSHIP: relationship,
          GUARDIAN_PHONE: contact.person.phone,
        });
      }
    }
  }
  if (previous) {
    const { sections } = previous.template;
    const answers = new Answers(previous.answers);
    for (const field of PERSON_FIELDS) {
      data.person[field] ??= valueOf(sections, answers, field);
    }
    for (const group of ['EMERGENCY_CONTACT', 'LEGAL_GUARDIAN'] as const) {
      if (data.groups[group].length > 0) continue;
      data.groups[group] = readGroup(sections, answers, group);
    }
  }
  return {
    name: person ? shownName(person) : admissionName(previous!),
    nationalId,
    previousAdmission: previous && {
      id: previous.id,
      admittedOn: isoDay(previous.admittedOn),
    },
    data,
  };
}

/** The guardian's answer that says the same as a contact's. */
const OF_GUARDIAN = {
  CONTACT_NAME: 'GUARDIAN_NAME',
  CONTACT_RELATIONSHIP: 'GUARDIAN_RELATIONSHIP',
  CONTACT_PHONE: 'GUARDIAN_PHONE',
} as const satisfies Values;

/**
 * An answer about the person or their people. If the guardian is also the
 * emergency contact, that's who the contact is.
 */
export function personalValue(
  sections: readonly Section[],
  answers: Answers,
  field: QuestionField,
  entry = 0,
): string | null {
  const isContact = GROUP_FIELDS.EMERGENCY_CONTACT.some((f) => f === field);
  if (!isContact || !guardianIsContact(sections, answers)) {
    return valueOf(sections, answers, field, entry);
  }
  const same = OF_GUARDIAN[field as keyof typeof OF_GUARDIAN];
  return same && entry === 0 ? valueOf(sections, answers, same) : null;
}

/** The people of a group, in order, without the blank ones. */
export function readGroup(
  sections: readonly Section[],
  answers: Answers,
  group: QuestionGroup,
): Values[] {
  return Array.from({ length: MAX_ENTRIES[group] }, (_, entry) => {
    const values: Values = {};
    for (const field of GROUP_FIELDS[group]) {
      values[field] = personalValue(sections, answers, field, entry);
    }
    return values;
  }).filter((values) => Object.values(values).some((v) => v !== null));
}

/**
 * The answers to add with "Usar sus datos": only over blank ones, never over
 * what they wrote. A group is filled whole, if nobody is in it.
 */
export function fillBlanks(
  sections: readonly Section[],
  answers: Answers,
  data: KnownData,
): AnswerValue[] {
  const filled: AnswerValue[] = [];
  const questions = sections.flatMap((s) => s.questions);
  for (const field of PERSON_FIELDS) {
    const question = questions.find((q) => q.field === field);
    const value = data.person[field];
    if (question && value && answers.get(question.id) === null) {
      filled.push({ questionId: question.id, entry: 0, value });
    }
  }
  for (const group of ['EMERGENCY_CONTACT', 'LEGAL_GUARDIAN'] as const) {
    if (readGroup(sections, answers, group).length > 0) continue;
    data.groups[group].slice(0, MAX_ENTRIES[group]).forEach((values, entry) => {
      for (const field of GROUP_FIELDS[group]) {
        const question = questions.find((q) => q.field === field);
        const value = values[field];
        if (question && value) {
          filled.push({ questionId: question.id, entry, value });
        }
      }
    });
  }
  // It starts ticked, but EDIN knows of another contact.
  const brought = new Answers(filled);
  const contact = valueOf(sections, brought, 'CONTACT_NAME');
  const guardian =
    valueOf(sections, answers, 'GUARDIAN_NAME') ??
    valueOf(sections, brought, 'GUARDIAN_NAME');
  const same = questions.find((q) => q.field === 'GUARDIAN_IS_CONTACT');
  if (same && contact && contact !== guardian) {
    filled.push({ questionId: same.id, entry: 0, value: null });
  }
  return filled;
}

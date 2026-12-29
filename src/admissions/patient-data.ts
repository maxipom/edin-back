import { randomUUID } from 'node:crypto';
import type {
  Prisma,
  QuestionField,
  QuestionGroup,
} from '../generated/prisma/client.js';
import type { Tx } from './admission-access.service.js';
import {
  type AnswerValue,
  Answers,
  FORM_SECTIONS,
  guardianIsContact,
  MAX_ENTRIES,
  questionOf,
  type Section,
  splitFullName,
  valueOf,
} from './admission-form.js';
import {
  GROUP_FIELDS,
  insuranceLine,
  PERSON_FIELDS,
  personalValue,
  readGroup,
} from './known-person.js';

/** What the form tells about the person goes to Person, Patient and contacts. */

/** Without the blank ones: what EDIN had isn't erased by an empty field. */
function withValue<T extends object>(data: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== null),
  ) as Partial<T>;
}

/**
 * The patient with the data of the form. If EDIN already had the person
 * (same DNI), it's the same row, up to date (HU-17, criterion 11).
 */
export async function savePatient(
  tx: Tx,
  sections: readonly Section[],
  answers: Answers,
  nationalId: string,
  modality: Prisma.PatientUncheckedCreateInput['modality'],
): Promise<string> {
  const read = (field: Parameters<typeof valueOf>[2]) =>
    valueOf(sections, answers, field);
  const existing = await tx.person.findUnique({
    where: { nationalId },
    include: { user: { select: { id: true } }, patient: true },
  });
  const fullName = read('FULL_NAME') ?? '';
  const birthDate = read('BIRTH_DATE');
  const data = {
    // How the name is split may have been corrected: kept if it's the same.
    ...(existing && `${existing.firstName} ${existing.lastName}` === fullName
      ? {}
      : splitFullName(fullName)),
    ...withValue({
      preferredName: read('PREFERRED_NAME'),
      pronouns: read('PRONOUNS'),
      birthDate: birthDate ? new Date(birthDate) : null,
      phone: read('PHONE'),
      email: read('EMAIL'),
      address: read('ADDRESS'),
      city: read('CITY'),
      province: read('PROVINCE'),
    }),
  };
  let personId: string;
  if (!existing) {
    const person = await tx.person.create({
      data: { ...splitFullName(fullName), ...data, nationalId },
    });
    personId = person.id;
  } else {
    personId = existing.id;
    // Someone of the team keeps their own data, edited in "Mi perfil".
    if (!existing.user) {
      await tx.person.update({ where: { id: personId }, data });
    }
  }

  const insurance = read('HEALTH_INSURANCE');
  const had = existing?.patient ? insuranceLine(existing.patient) : null;
  const patientData = {
    modality: modality ?? null,
    ...(insurance && insurance !== had
      ? { healthInsurance: insurance, healthInsurancePlan: null }
      : {}),
  };
  const patient = await tx.patient.upsert({
    where: { personId },
    update: patientData,
    create: { personId, ...patientData },
  });

  // The contacts of this form replace the previous ones. The adult form
  // doesn't ask for guardians: the ones they had stay.
  await replaceContacts(tx, patient.id, 'EMERGENCY_CONTACT', sections, answers);
  if (readGroup(sections, answers, 'LEGAL_GUARDIAN').length > 0) {
    await replaceContacts(tx, patient.id, 'LEGAL_GUARDIAN', sections, answers);
  }
  return patient.id;
}

/** A contact may be loaded with one name only: "Marta". */
const contactName = (name: string) =>
  name.includes(' ') ? splitFullName(name) : { firstName: name, lastName: '' };

/**
 * The people of a group, as the form has them now, in place of the previous
 * ones, which stay inactive (ADR-005).
 */
async function replaceContacts(
  tx: Tx,
  patientId: string,
  group: QuestionGroup,
  sections: readonly Section[],
  answers: Answers,
): Promise<void> {
  const emergency = group === 'EMERGENCY_CONTACT';
  const active = { patientId, active: true };
  await tx.patientContact.updateMany({
    where: {
      ...active,
      ...(emergency
        ? { isLegalGuardian: false }
        : { isLegalGuardian: true, isEmergencyContact: false }),
    },
    data: { active: false },
  });
  // Someone who was both things stays as the other one.
  await tx.patientContact.updateMany({
    where: { ...active, isEmergencyContact: true, isLegalGuardian: true },
    data: emergency
      ? { isEmergencyContact: false }
      : { isLegalGuardian: false },
  });
  // Written in two queries, however many they are: assigning a therapist
  // does this inside a long transaction. The ids are made here because
  // createMany() doesn't return them.
  const people = readGroup(sections, answers, group).map((values) => ({
    personId: randomUUID(),
    values,
  }));
  if (people.length === 0) return;
  await tx.person.createMany({
    data: people.map(({ personId, values: c }) => ({
      id: personId,
      ...contactName(c.CONTACT_NAME ?? c.GUARDIAN_NAME ?? ''),
      phone: c.CONTACT_PHONE ?? c.GUARDIAN_PHONE ?? null,
      address: c.CONTACT_ADDRESS ?? null,
    })),
  });
  await tx.patientContact.createMany({
    data: people.map(({ personId, values: c }, position) => ({
      patientId,
      personId,
      isEmergencyContact: emergency,
      isLegalGuardian: !emergency,
      position,
      relationship: c.CONTACT_RELATIONSHIP ?? c.GUARDIAN_RELATIONSHIP ?? '',
    })),
  });
}

/**
 * The groups whose people are others now. The guardian's data is also the
 * contact's when they're the same person.
 */
function changedGroups(
  sections: readonly Section[],
  answers: Answers,
  changed: ReadonlySet<QuestionField>,
): QuestionGroup[] {
  const any = (group: QuestionGroup) =>
    GROUP_FIELDS[group].some((field) => changed.has(field));
  const guardian = any('LEGAL_GUARDIAN');
  const contact =
    any('EMERGENCY_CONTACT') ||
    changed.has('GUARDIAN_IS_CONTACT') ||
    (guardian && guardianIsContact(sections, answers));
  return [
    ...(contact ? (['EMERGENCY_CONTACT'] as const) : []),
    ...(guardian ? (['LEGAL_GUARDIAN'] as const) : []),
  ];
}

/** Person's column of each answer that is copied as it is. */
const COLUMNS = {
  PREFERRED_NAME: 'preferredName',
  PRONOUNS: 'pronouns',
  PHONE: 'phone',
  EMAIL: 'email',
  ADDRESS: 'address',
  CITY: 'city',
  PROVINCE: 'province',
  NATIONAL_ID: 'nationalId',
} as const satisfies Partial<
  Record<QuestionField, keyof Prisma.PersonUncheckedUpdateInput>
>;

/**
 * A change of the form once they're a patient (HU-16): only what changed,
 * and what was emptied is emptied.
 */
export async function updatePatient(
  tx: Tx,
  patientId: string,
  sections: readonly Section[],
  answers: Answers,
  changed: ReadonlySet<QuestionField>,
): Promise<void> {
  const read = (field: QuestionField) => valueOf(sections, answers, field);
  const { person } = await tx.patient.findUniqueOrThrow({
    where: { id: patientId },
    select: { person: { include: { user: { select: { id: true } } } } },
  });
  const birthDate = read('BIRTH_DATE');
  const identity: Prisma.PersonUncheckedUpdateInput = {
    ...(changed.has('NATIONAL_ID') ? { nationalId: read('NATIONAL_ID') } : {}),
    ...(changed.has('BIRTH_DATE') && birthDate
      ? { birthDate: new Date(birthDate) }
      : {}),
  };
  const data: Prisma.PersonUncheckedUpdateInput = {
    ...(changed.has('FULL_NAME') ? splitFullName(read('FULL_NAME') ?? '') : {}),
    ...Object.fromEntries(
      Object.entries(COLUMNS)
        .filter(([field]) => changed.has(field as QuestionField))
        .map(([field, column]) => [column, read(field as QuestionField)]),
    ),
    ...identity,
  };
  await tx.person.update({
    where: { id: person.id },
    // Someone of the team keeps their own data, edited in "Mi perfil".
    data: person.user ? identity : data,
  });
  if (changed.has('HEALTH_INSURANCE')) {
    await tx.patient.update({
      where: { id: patientId },
      data: {
        healthInsurance: read('HEALTH_INSURANCE'),
        healthInsurancePlan: null,
      },
    });
  }
  for (const group of changedGroups(sections, answers, changed)) {
    await replaceContacts(tx, patientId, group, sections, answers);
  }
}

/**
 * Someone admitted twice has two forms, and each therapist may see another
 * one (patientFormIds()): who the person is and how to reach them has to
 * say the same in both. What was said in an interview isn't copied.
 */
export async function shareAnswers(
  tx: Tx,
  from: { admissionId: string; patientId: string; userId: string },
  sections: readonly Section[],
  answers: Answers,
  changed: ReadonlySet<QuestionField>,
): Promise<void> {
  // A contact is copied whole, with everyone in its group.
  const groups = changedGroups(sections, answers, changed);
  const slots = [
    ...[...PERSON_FIELDS, 'NATIONAL_ID' as const]
      .filter((field) => changed.has(field))
      .map((field) => ({ field, entries: 1 })),
    ...groups.flatMap((group) =>
      GROUP_FIELDS[group].map((field) => ({
        field,
        entries: MAX_ENTRIES[group],
      })),
    ),
  ];
  if (slots.length === 0) return;
  const others = await tx.admission.findMany({
    where: {
      patientId: from.patientId,
      assignedAt: { not: null },
      id: { not: from.admissionId },
    },
    include: {
      template: { include: { sections: FORM_SECTIONS } },
      answers: { orderBy: { answeredAt: 'asc' } },
    },
  });
  const answeredAt = new Date();
  for (const other of others) {
    const theirs = new Answers(other.answers);
    const their = other.template.sections;
    const rows = slots.flatMap(({ field, entries }): AnswerValue[] => {
      const question = questionOf(their, field);
      // Each form asks for its own things.
      if (!question || !questionOf(sections, field)) return [];
      return Array.from({ length: entries }, (_, entry) => ({
        questionId: question.id,
        entry,
        value: personalValue(sections, answers, field, entry),
      })).filter((a) => theirs.get(a.questionId, a.entry) !== a.value);
    });
    // Whether the contact is the guardian, or someone else: also from a form
    // that doesn't ask, where the contact always has their own data.
    const same = questionOf(their, 'GUARDIAN_IS_CONTACT');
    if (same && groups.includes('EMERGENCY_CONTACT')) {
      const value = valueOf(sections, answers, 'GUARDIAN_IS_CONTACT');
      if (theirs.get(same.id) !== value) {
        rows.push({ questionId: same.id, entry: 0, value });
      }
    }
    await tx.admissionAnswer.createMany({
      data: rows.map((row) => ({
        ...row,
        admissionId: other.id,
        answeredById: from.userId,
        answeredAt,
      })),
    });
  }
}

/** The fields with a value: what a new admission brings to the others. */
export function answeredFields(
  sections: readonly Section[],
  answers: Answers,
): Set<QuestionField> {
  const fields = sections
    .flatMap((s) => s.questions)
    .flatMap((q) => q.field ?? []);
  return new Set(fields.filter((f) => valueOf(sections, answers, f) !== null));
}

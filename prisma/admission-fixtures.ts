/**
 * Fills the form of an admission directly in the database, for the seed and
 * the e2e tests, with the same summary the app writes. Never used by the app.
 */
import {
  Answers,
  FORM_SECTIONS,
  MAX_ENTRIES,
  type Question,
  shownSections,
  summaryOf,
} from '../src/admissions/admission-form.js';
import type {
  AdmissionForm,
  PrismaClient,
  QuestionField,
  SessionModality,
} from '../src/generated/prisma/client.js';

type Db = Pick<PrismaClient, 'formTemplate' | 'admission' | 'admissionClosure'>;

export interface AdmissionInput {
  form?: AdmissionForm;
  fullName: string;
  /** "YYYY-MM-DD". */
  admittedOn: string;
  modality?: SessionModality;
  inChargeId: string;
  /** Loaded values: one, or one per contact. */
  values?: Partial<Record<QuestionField, string | string[]>>;
  /** Fills every question of the first N sections that `values` leaves out. */
  completeSections?: number;
  closed?: { at: Date; reason: string; byId: string };
  /** When the values were loaded; now, if it isn't said. */
  answeredAt?: Date;
}

/** Enough for the required sections of both forms, except the DNI. */
export const CONTACT_VALUES = {
  BIRTH_DATE: '1992-03-01',
  PHONE: '11 5555-1234',
  ADDRESS: 'Av. Siempreviva 742',
  CITY: 'CABA',
  PROVINCE: 'CABA',
  CONTACT_NAME: 'Marta Paredes',
  CONTACT_RELATIONSHIP: 'madre',
  CONTACT_PHONE: '11 5555-9876',
  CONTACT_ADDRESS: 'Av. Siempreviva 742',
  GUARDIAN_NAME: 'Marta Paredes',
  GUARDIAN_RELATIONSHIP: 'madre',
  GUARDIAN_PHONE: '11 5555-9876',
  REASON:
    'Consulta por angustia en el trabajo y dificultades para dormir desde hace unos meses.',
} as const satisfies Partial<Record<QuestionField, string>>;

/** The rest have few rules: any text will do. */
function anyValue({ type, options }: Question): string {
  if (type === 'YES_NO') return 'false';
  if (type === 'CHECKBOX' || type === 'CHOICES') return 'true';
  return type === 'CHOICE' ? options[0]!.label : 'Sin particularidades.';
}

export async function createAdmission(db: Db, a: AdmissionInput) {
  const template = await db.formTemplate.findFirstOrThrow({
    where: { form: a.form ?? 'ADULT' },
    orderBy: { version: 'desc' },
    include: { sections: FORM_SECTIONS },
  });
  const values: Partial<Record<QuestionField, string | string[]>> = {
    JUDICIAL: 'false',
    ...a.values,
    FULL_NAME: a.fullName,
  };
  const sections = shownSections(template.sections, values.JUDICIAL === 'true');
  const answers = sections.flatMap((section, index) =>
    section.questions.flatMap((q) => {
      const known = q.field && values[q.field];
      if (known) {
        return [known]
          .flat()
          .slice(0, q.group ? MAX_ENTRIES[q.group] : 1)
          .map((value, entry) => ({ questionId: q.id, entry, value }));
      }
      return index < (a.completeSections ?? 0) && !q.field
        ? [{ questionId: q.id, entry: 0, value: anyValue(q) }]
        : [];
    }),
  );
  const admission = await db.admission.create({
    data: {
      templateId: template.id,
      admittedOn: new Date(a.admittedOn),
      modality: a.modality ?? 'IN_PERSON',
      inChargeId: a.inChargeId,
      ...summaryOf(template.sections, new Answers(answers)),
      closedAt: a.closed?.at ?? null,
      answers: {
        create: answers.map((v) => ({
          ...v,
          answeredById: a.inChargeId,
          ...(a.answeredAt ? { answeredAt: a.answeredAt } : {}),
        })),
      },
    },
  });
  if (a.closed) {
    await db.admissionClosure.create({
      data: {
        admissionId: admission.id,
        reason: a.closed.reason,
        closedById: a.closed.byId,
        closedAt: a.closed.at,
      },
    });
  }
  return admission;
}

import { Injectable } from '@nestjs/common';
import {
  AdmissionAccessService,
  type FullAdmission,
} from '../admissions/admission-access.service.js';
import {
  Answers,
  entriesIn,
  guardianIsContact,
  type Question,
  type Section,
  shownSections,
  valueOf,
} from '../admissions/admission-form.js';
import { sectionsOf } from '../admissions/form-sections.js';
import { addressLine } from '../common/address-line.js';
import { insuranceLine } from '../admissions/known-person.js';
import { dottedDni, slashDate } from '../admissions/personal-changes.js';
import { notFound } from '../clinical-records/clinical-access.js';
import { formOfRecord } from '../clinical-records/patient-forms.js';
import { centerDay, isoDay } from '../clinical-records/clinical-dates.js';
import type {
  DiagnosisStatus,
  QuestionGroup,
  SessionModality,
  Signature,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type Field = [label: string, value: string];

export interface FormBlock {
  title: string;
  sections: { title: string; fields: Field[] }[];
}

export interface PrintedSignature {
  signerName: string;
  signerRole: string | null;
  licenseNumber: string | null;
  signedAt: Date;
}

export type Entry = {
  /** "YYYY-MM-DD": the order of the copy. */
  day: string;
} & (
  | {
      type: 'evolution';
      therapistName: string;
      modality: SessionModality;
      sections: { title: string; text: string }[];
      signature: PrintedSignature;
      notes: { text: string; signature: PrintedSignature }[];
    }
  | {
      type: 'diagnosis';
      status: DiagnosisStatus;
      text: string;
      recordedByName: string;
      licenseNumber: string | null;
      /** Corrected later. */
      wrong: boolean;
    }
);

/**
 * One clinical record, as its copy tells it (HU-29, criterion 8). Nothing
 * here can say that the patient has others.
 */
export interface PatientDossier {
  /** Legal names: this is for the court, not for a screen (criterion 9). */
  legalName: string;
  /** "Paredes Lucía", for the name of the file. */
  sortName: string;
  preferredName: string | null;
  nationalId: string | null;
  birthDate: string | null;
  record: { area: string; therapistName: string; periods: string };
  personal: Field[];
  forms: FormBlock[];
  /** Oldest first. */
  entries: Entry[];
}

const GROUP_TITLE: Record<QuestionGroup, string> = {
  EMERGENCY_CONTACT: 'Contacto de emergencia',
  LEGAL_GUARDIAN: 'Persona a cargo',
};

const MODALITY: Record<SessionModality, string> = {
  IN_PERSON: 'Presencial',
  VIRTUAL: 'Virtual',
};
export const modalityLabel = (m: SessionModality) => MODALITY[m];

const legalName = (p: { firstName: string; lastName: string }) =>
  `${p.firstName} ${p.lastName}`.trim();

const signatureSelect = {
  signerName: true,
  signerRole: true,
  licenseNumber: true,
  signedAt: true,
} satisfies Partial<Record<keyof Signature, true>>;

/** Reads what goes in a copy. Drafts never come out of the database. */
@Injectable()
export class CopyDocumentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly admissions: AdmissionAccessService,
  ) {}

  async dossier(recordId: string): Promise<PatientDossier> {
    const record = await this.prisma.clinicalRecord.findUnique({
      where: { id: recordId },
      include: {
        area: { select: { name: true } },
        therapist: { select: { person: true } },
        closures: { orderBy: { closedAt: 'asc' } },
        diagnoses: {
          orderBy: { recordedAt: 'asc' },
          include: {
            recordedBy: { select: { person: true } },
            correctedBy: { select: { id: true } },
          },
        },
        evolutions: {
          where: { signatureId: { not: null } },
          include: {
            signature: { select: signatureSelect },
            sections: { orderBy: { position: 'asc' } },
            notes: {
              orderBy: { createdAt: 'asc' },
              include: { signature: { select: signatureSelect } },
            },
          },
        },
        patient: {
          include: {
            person: true,
            contacts: {
              where: { active: true },
              orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
              include: { person: true },
            },
            admissions: {
              where: { assignedAt: { not: null } },
              orderBy: { assignedAt: 'desc' },
              select: { id: true, assignedAt: true, clinicalRecordId: true },
            },
          },
        },
      },
    });
    if (!record) throw notFound();
    const { patient } = record;
    const { person } = patient;

    const entries = [
      ...record.evolutions.map((e) => ({
        type: 'evolution' as const,
        day: isoDay(e.sessionDate),
        at: e.signature!.signedAt,
        therapistName: e.signature!.signerName,
        modality: e.modality,
        sections: e.sections.filter((s) => s.text.trim() !== ''),
        signature: e.signature!,
        notes: e.notes,
      })),
      ...record.diagnoses.map((d) => ({
        type: 'diagnosis' as const,
        day: centerDay(d.recordedAt),
        at: d.recordedAt,
        status: d.status,
        text: d.text,
        recordedByName: legalName(d.recordedBy.person),
        licenseNumber: d.licenseNumber,
        wrong: d.correctedBy !== null,
      })),
    ].sort(
      (a, b) => a.day.localeCompare(b.day) || a.at.getTime() - b.at.getTime(),
    );

    const form = formOfRecord(patient.admissions, record);
    return {
      legalName: legalName(person),
      sortName: `${person.lastName} ${person.firstName}`.trim(),
      preferredName: person.preferredName,
      nationalId: person.nationalId && dottedDni(person.nationalId),
      birthDate: person.birthDate && slashDate(isoDay(person.birthDate)),
      record: {
        area: record.area.name,
        therapistName: legalName(record.therapist.person),
        periods: periodsOf(isoDay(record.openedAt), record.closures),
      },
      personal: withValue([
        ['Pronombres', person.pronouns],
        ['Teléfono', person.phone],
        ['Correo electrónico', person.email],
        ['Domicilio', addressLine(person)],
        ['Cobertura de salud', insuranceLine(patient)],
        ['Modalidad', patient.modality && MODALITY[patient.modality]],
        ...patient.contacts.map((c): [string, string] => [
          c.isLegalGuardian ? 'Persona a cargo' : 'Contacto de emergencia',
          [
            legalName(c.person),
            c.relationship,
            c.person.phone,
            c.person.address,
          ]
            .filter(Boolean)
            .join(' · '),
        ]),
      ]),
      forms: form ? await this.formsOf(form.id) : [],
      entries,
    };
  }

  /** The form as it is now and, apart, as it was when they were assigned. */
  private async formsOf(admissionId: string): Promise<FormBlock[]> {
    const admission = await this.admissions.find(admissionId);
    const latest = await this.admissions.answers(admission, this.prisma, {
      latest: true,
    });
    const photo = await this.admissions.answers(admission);
    const kind =
      admission.template.form === 'ADULT'
        ? 'Personas adultas'
        : 'Infantojuvenil';
    const admittedOn = slashDate(isoDay(admission.admittedOn));
    return [
      {
        title: `Ficha del paciente · ${kind}`,
        sections: formSections(currentSections(admission), latest),
      },
      {
        title: `Ficha original de la admisión del ${admittedOn}`,
        sections: formSections(sectionsOf(admission), photo),
      },
    ];
  }
}

const currentSections = (admission: FullAdmission): Section[] => [
  ...admission.template.sections,
  ...admission.addedSections.filter((s) => !s.removedAt),
];

/** Only what was answered; a section without answers isn't there. */
export function formSections(
  sections: readonly Section[],
  answers: Answers,
): FormBlock['sections'] {
  const judicial = valueOf(sections, answers, 'JUDICIAL') === 'true';
  // What was loaded before ticking it is no longer who the contact is.
  const noContact = guardianIsContact(sections, answers);
  return shownSections(sections, judicial)
    .map((section) => ({
      title: section.title,
      fields: section.questions
        .filter((q) => !(noContact && q.group === 'EMERGENCY_CONTACT'))
        .flatMap((q) =>
          Array.from(
            // The options of a list go together.
            { length: q.type === 'CHOICES' ? 1 : entriesIn(q) },
            (
              _,
              entry,
            ): {
              entry: number;
              group: QuestionGroup | null;
              field: Field;
            } | null => {
              const value =
                q.type === 'CHOICES'
                  ? chosen(q, answers)
                  : answers.get(q.id, entry);
              if (value === null) return null;
              const which = entry > 0 ? ` ${entry + 1}` : '';
              const label = q.group
                ? `${GROUP_TITLE[q.group]}${which}: ${q.label.toLowerCase()}`
                : q.label;
              return {
                entry,
                group: q.group,
                field: [label, valueText(q, value)],
              };
            },
          ).filter((f) => f !== null),
        )
        // Each contact with their own data together.
        .map((f, position) => ({ ...f, position }))
        .sort((a, b) =>
          a.group && a.group === b.group
            ? a.entry - b.entry || a.position - b.position
            : a.position - b.position,
        )
        .map((f) => f.field),
    }))
    .filter((s) => s.fields.length > 0);
}

/** "Orientación familiar · Articulación escolar". */
const chosen = (question: Question, answers: Answers): string | null =>
  question.options
    .filter((_, entry) => answers.get(question.id, entry) !== null)
    .map((o) => o.label)
    .join(' · ') || null;

function valueText({ type, field }: Question, value: string): string {
  if (type === 'YES_NO' || type === 'CHECKBOX')
    return value === 'true' ? 'Sí' : 'No';
  if (type === 'DATE') return slashDate(value);
  return field === 'NATIONAL_ID' || field === 'GUARDIAN_NATIONAL_ID'
    ? dottedDni(value)
    : value;
}

/** "del 04/02/2025 al 28/02/2026 y desde el 10/03/2026". */
export function periodsOf(
  openedAt: string,
  closures: readonly { closedAt: Date; reopenedAt: Date | null }[],
): string {
  const periods: string[] = [];
  let from: string | null = openedAt;
  for (const c of closures) {
    if (from) {
      periods.push(
        `del ${slashDate(from)} al ${slashDate(centerDay(c.closedAt))}`,
      );
    }
    from = c.reopenedAt && centerDay(c.reopenedAt);
  }
  if (from) periods.push(`desde el ${slashDate(from)}`);
  return new Intl.ListFormat('es', { type: 'conjunction' }).format(periods);
}

const withValue = (fields: [string, string | null][]) =>
  fields.filter((f): f is Field => f[1] !== null && f[1] !== '');

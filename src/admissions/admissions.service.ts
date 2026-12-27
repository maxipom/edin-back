import { BadRequestException, Injectable } from '@nestjs/common';
import type { RequestOrigin } from '../activity-log/activity-log.service.js';
import { PERMISSIONS } from '../auth/permissions.js';
import type { SessionUser } from '../auth/session-user.js';
import {
  canRead,
  conflict,
  notFound,
} from '../clinical-records/clinical-access.js';
import { centerDay, isoDay } from '../clinical-records/clinical-dates.js';
import { shownName } from '../clinical-records/clinical-names.js';
import type {
  AdmissionForm,
  QuestionField,
  QuestionGroup,
  QuestionType,
  SessionModality,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AdmissionAccessService,
  type FullAdmission,
  requireInProgress,
} from './admission-access.service.js';
import {
  admissionAge,
  admissionName,
  type AnswerValue,
  Answers,
  FORM_SECTIONS,
  MAX_ENTRIES,
  type Question,
  questionOf,
  readValue,
  type Section,
  type SectionStatus,
  shownSections,
  statusOf,
  summaryOf,
} from './admission-form.js';
import type {
  NewAdmissionInput,
  SaveSectionInput,
} from './admissions.schemas.js';
import {
  type Duplicate,
  fillBlanks,
  findDuplicate,
  findKnownPerson,
} from './known-person.js';

export interface QuestionItem {
  id: string;
  label: string;
  help: string | null;
  type: QuestionType;
  required: boolean;
  field: QuestionField | null;
  group: QuestionGroup | null;
}

export interface SectionItem {
  id: string;
  title: string;
  indexTitle: string;
  required: boolean;
  status: SectionStatus;
  questions: QuestionItem[];
  /** Only the ones with a value. */
  answers: { questionId: string; entry: number; value: string }[];
}

export interface ClosureItem {
  id: string;
  reason: string;
  closedByName: string;
  /** Days, "YYYY-MM-DD". */
  closedAt: string;
  reactivatedByName: string | null;
  reactivatedAt: string | null;
}

/** GET /admissions/:id (HU-14, criteria 4 to 8). */
export interface AdmissionPage {
  id: string;
  name: string;
  state: 'IN_PROGRESS' | 'STARTED' | 'CLOSED';
  form: AdmissionForm;
  age: number | null;
  admittedOn: string;
  modality: SessionModality;
  inChargeName: string;
  /** Every required section is complete. */
  ready: boolean;
  completedSections: number;
  totalSections: number;
  canAssign: boolean;
  sections: SectionItem[];
  /** Newest first. While closed, the first one is why. */
  closures: ClosureItem[];
  started: {
    area: string;
    therapistName: string;
    on: string;
    /** Only for those who may open the patient's page. */
    patientId: string | null;
  } | null;
}

export interface SavedSection {
  admission: AdmissionPage;
  /** Saved, but without the DNI: it's in another admission in progress. */
  duplicate: Duplicate | null;
}

/** Creates admissions and fills their form (HU-14, HU-62). */
@Injectable()
export class AdmissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AdmissionAccessService,
  ) {}

  async create(
    input: NewAdmissionInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<{ id: string }> {
    if (!(await this.maybeInCharge(input.inChargeId))) {
      throw invalid({ inChargeId: 'INVALID' });
    }
    const template = await this.prisma.formTemplate.findFirstOrThrow({
      where: { form: input.form },
      orderBy: { version: 'desc' },
      include: { sections: FORM_SECTIONS },
    });
    const { sections } = template;
    const values: AnswerValue[] = [
      {
        questionId: required(questionOf(sections, 'FULL_NAME')).id,
        entry: 0,
        value: input.fullName,
      },
      {
        questionId: required(questionOf(sections, 'JUDICIAL')).id,
        entry: 0,
        value: String(input.judicial),
      },
    ];
    const admission = await this.prisma.admission.create({
      data: {
        templateId: template.id,
        admittedOn: new Date(input.admittedOn),
        modality: input.modality,
        inChargeId: input.inChargeId,
        ...summaryOf(sections, new Answers(values)),
        answers: {
          create: values.map((v) => ({ ...v, answeredById: user.id })),
        },
      },
    });
    await this.access.log(admission, user, origin, 'admission_created');
    return { id: admission.id };
  }

  /** The page of an admission. Opening it is logged. */
  async open(
    id: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<AdmissionPage> {
    const admission = await this.access.find(id);
    await this.access.log(admission, user, origin, 'admission_viewed');
    return this.pageOf(admission, user);
  }

  /**
   * Saves the answers of one section that the person changed, over whatever
   * the others hold now: two people in the same section don't undo each
   * other's fields.
   */
  async saveSection(
    id: string,
    sectionId: string,
    input: SaveSectionInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<SavedSection> {
    const result = await this.access.change(id, async (tx, admission) => {
      requireInProgress(admission);
      const { sections } = admission.template;
      const section = sections.find((s) => s.id === sectionId);
      if (!section) throw notFound();
      const answers = await this.access.answers(admission, tx);

      const changes = readSection(section, input).filter(
        (a) => answers.get(a.questionId, a.entry) !== a.value,
      );
      let confirmed = admission.personConfirmed;
      let duplicate: Duplicate | null = null;
      const dni = section.questions.find((q) => q.field === 'NATIONAL_ID');
      if (dni) {
        const changed = changes.findIndex((c) => c.questionId === dni.id);
        if (changed >= 0) {
          const value = changes[changed]!.value;
          duplicate = value ? await findDuplicate(tx, value, id) : null;
          if (duplicate) changes.splice(changed, 1);
          else confirmed = false;
        }
      }
      changes.forEach((c) => answers.set(c));

      const nationalId = dni ? answers.get(dni.id) : null;
      const known =
        nationalId && !confirmed && !duplicate
          ? await findKnownPerson(tx, nationalId, id)
          : null;
      if (known) {
        const { data, ...shown } = known;
        // Nothing is saved: what they wrote stays on their screen.
        if (!input.useKnownPerson) throw conflict('KNOWN_PERSON', { ...shown });
        const filled = fillBlanks(sections, answers, data);
        filled.forEach((f) => answers.set(f));
        changes.push(...filled);
        confirmed = true;
      }

      if (changes.length > 0) {
        // The same instant for all: they were saved together.
        const answeredAt = new Date();
        await tx.admissionAnswer.createMany({
          data: changes.map((c) => ({
            ...c,
            admissionId: id,
            answeredById: user.id,
            answeredAt,
          })),
        });
      }
      await tx.admission.update({
        where: { id },
        data: { ...summaryOf(sections, answers), personConfirmed: confirmed },
      });
      return { section, duplicate, usedKnownPerson: known !== null };
    });

    const admission = await this.access.find(id);
    await this.access.log(
      admission,
      user,
      origin,
      'admission_section_saved',
      result.section.title,
    );
    if (result.usedKnownPerson) {
      await this.access.log(admission, user, origin, 'known_person_used');
    }
    return {
      admission: await this.pageOf(admission, user),
      duplicate: result.duplicate,
    };
  }

  private async pageOf(
    admission: FullAdmission,
    user: SessionUser,
  ): Promise<AdmissionPage> {
    const [answers, inCharge, record] = await Promise.all([
      this.access.answers(admission),
      this.prisma.user.findUniqueOrThrow({
        where: { id: admission.inChargeId },
        select: { person: true },
      }),
      admission.clinicalRecordId
        ? this.prisma.clinicalRecord.findUnique({
            where: { id: admission.clinicalRecordId },
            select: {
              therapistId: true,
              therapist: { select: { person: true } },
              area: { select: { name: true } },
            },
          })
        : null,
    ]);
    return {
      id: admission.id,
      name: admissionName(admission),
      state: admission.assignedAt
        ? 'STARTED'
        : admission.closedAt
          ? 'CLOSED'
          : 'IN_PROGRESS',
      form: admission.template.form,
      age: admissionAge(admission.birthDate),
      admittedOn: isoDay(admission.admittedOn),
      modality: admission.modality,
      inChargeName: shownName(inCharge.person),
      ready: admission.ready,
      completedSections: admission.completedSections,
      totalSections: admission.totalSections,
      canAssign: user.permissions.includes(PERMISSIONS.PATIENTS_ASSIGN),
      sections: shownSections(
        admission.template.sections,
        admission.judicial,
      ).map((s) => sectionItem(s, answers)),
      closures: admission.closures.map((c) => ({
        id: c.id,
        reason: c.reason,
        closedByName: shownName(c.closedBy.person),
        closedAt: centerDay(c.closedAt),
        reactivatedByName: c.reactivatedBy && shownName(c.reactivatedBy.person),
        reactivatedAt: c.reactivatedAt && centerDay(c.reactivatedAt),
      })),
      started:
        record && admission.assignedAt
          ? {
              area: record.area.name,
              therapistName: shownName(record.therapist.person),
              on: centerDay(admission.assignedAt),
              patientId: canRead(user, record) ? admission.patientId : null,
            }
          : null,
    };
  }

  /** Active, with a role that registers admissions. */
  private async maybeInCharge(userId: string): Promise<boolean> {
    const found = await this.prisma.user.count({
      where: { id: userId, ...REGISTERS_ADMISSIONS },
    });
    return found > 0;
  }
}

/** The people an admission can be "A cargo de". */
export const REGISTERS_ADMISSIONS = {
  status: 'ACTIVE' as const,
  roles: {
    some: {
      role: {
        active: true,
        permissions: { some: { permission: 'ADMISSIONS_REGISTER' as const } },
      },
    },
  },
};

const invalid = (fields: Record<string, string>) =>
  new BadRequestException({ statusCode: 400, code: 'VALIDATION', fields });

function required(question: Question | undefined): Question {
  if (!question) throw new Error('The form lacks a question EDIN relies on');
  return question;
}

/**
 * The values as they're stored. 400 if one can't be, with the code of each:
 * { fields: { "<questionId>:<entry>": "INVALID" } }.
 */
function readSection(section: Section, input: SaveSectionInput): AnswerValue[] {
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

function sectionItem(section: Section, answers: Answers): SectionItem {
  return {
    id: section.id,
    title: section.title,
    indexTitle: section.indexTitle ?? section.title,
    required: section.required,
    status: statusOf(section, answers),
    questions: section.questions.map((q) => ({
      id: q.id,
      label: q.label,
      help: q.help,
      type: q.type,
      required: q.required,
      field: q.field,
      group: q.group,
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

import { Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type DataChange,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import {
  actorOf,
  conflict,
  manages,
  notFound,
  patientForbidden,
  recordScopeOf,
  treats,
} from '../clinical-records/clinical-access.js';
import {
  ageOn,
  centerDay,
  isoDay,
} from '../clinical-records/clinical-dates.js';
import { shownName } from '../clinical-records/clinical-names.js';
import { patientFormIds } from '../clinical-records/patient-forms.js';
import {
  type AdmissionForm,
  Prisma,
  type QuestionField,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AdmissionAccessService,
  type FullAdmission,
  type Tx,
} from './admission-access.service.js';
import {
  Answers,
  type Question,
  type Section,
  shownSections,
  statusOf,
  valueOf,
} from './admission-form.js';
import type {
  NewSectionInput,
  SavePatientSectionInput,
} from './admissions.schemas.js';
import {
  addSection,
  invalid,
  readSection,
  removeSection,
  type SectionItem,
  sectionItem,
} from './form-sections.js';
import { shareAnswers, updatePatient } from './patient-data.js';
import { personalChanges } from './personal-changes.js';

/** GET /patients/:id/form (HU-16). */
export interface PatientFormPage {
  patientId: string;
  name: string;
  age: number | null;
  /** The one shown. */
  admissionId: string;
  form: AdmissionForm;
  admittedOn: string;
  /** Every one the viewer may open, newest first: usually only one. */
  forms: { admissionId: string; form: AdmissionForm; admittedOn: string }[];
  /** "Editar", "+ Agregar sección" and "Quitar sección". */
  canEdit: boolean;
  completedSections: number;
  totalSections: number;
  sections: SectionItem[];
}

/** Only Dirección changes them once they're a patient (criterion 7). */
const LOCKED: readonly (QuestionField | null)[] = ['NATIONAL_ID', 'BIRTH_DATE'];

interface Attempt {
  user: SessionUser;
  origin: RequestOrigin;
  action: string;
}

/** What a change leaves in the activity log. */
interface Saved {
  title: string;
  changes?: DataChange[];
}

/** What the viewer has in front, read again inside every change. */
interface View {
  patient: PatientRow;
  admission: FullAdmission;
  formIds: string[];
  sections: Section[];
  answers: Answers;
  canEdit: boolean;
}

const patientInclude = {
  person: true,
  clinicalRecords: { select: { therapistId: true, closedAt: true } },
} satisfies Prisma.PatientInclude;
type PatientRow = Prisma.PatientGetPayload<{ include: typeof patientInclude }>;

/**
 * "Ver ficha": the form of the admission, from the patient's page, with
 * what changed since (HU-16). The treating therapist and Dirección edit it;
 * Admisión keeps seeing the photo of when they assigned it.
 */
@Injectable()
export class PatientFormService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AdmissionAccessService,
    private readonly activityLog: ActivityLogService,
  ) {}

  async open(
    patientId: string,
    admissionId: string | undefined,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<PatientFormPage> {
    const attempt = { user, origin, action: 'patient_form_viewed' };
    const view = await this.authorize(patientId, admissionId, attempt);
    await this.log(patientId, view.admission, attempt, 'success');
    return this.pageOf(view, user);
  }

  /** Saves what changed in one section: the latest answers are the shown ones. */
  async saveSection(
    patientId: string,
    admissionId: string,
    sectionId: string,
    input: SavePatientSectionInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<PatientFormPage> {
    return this.change(
      patientId,
      admissionId,
      { user, origin, action: 'patient_form_section_saved' },
      async (tx, { sections, answers }) => {
        const section = sections.find((s) => s.id === sectionId);
        if (!section) throw notFound();
        const changes = readSection(section, input).filter(
          (a) => answers.get(a.questionId, a.entry) !== a.value,
        );
        this.refuseLocked(section, changes, user);
        const { title } = section;
        if (changes.length === 0) return { title };
        const personal = personalChanges(section, answers, changes);

        const answeredAt = new Date();
        await tx.admissionAnswer.createMany({
          data: changes.map((c) => ({
            ...c,
            admissionId,
            answeredById: user.id,
            answeredAt,
          })),
        });
        changes.forEach((c) => answers.set(c));
        const changed = new Set(
          changes.flatMap(
            (c) =>
              section.questions.find((q) => q.id === c.questionId)?.field ?? [],
          ),
        );
        if (changed.has('NATIONAL_ID')) {
          await this.requireFreeDni(tx, patientId, sections, answers);
        }
        await updatePatient(tx, patientId, sections, answers, changed);
        await shareAnswers(
          tx,
          { admissionId, patientId, userId: user.id },
          sections,
          answers,
          changed,
        );
        return { title, changes: personal };
      },
    );
  }

  async addSection(
    patientId: string,
    admissionId: string,
    input: NewSectionInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<PatientFormPage> {
    return this.change(
      patientId,
      admissionId,
      { user, origin, action: 'patient_form_section_added' },
      async (tx, { admission, sections }) => {
        await addSection(tx, admission, sections, input, user.id);
        return { title: input.title };
      },
    );
  }

  async removeSection(
    patientId: string,
    admissionId: string,
    sectionId: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<PatientFormPage> {
    return this.change(
      patientId,
      admissionId,
      { user, origin, action: 'patient_form_section_removed' },
      async (tx, { sections, answers }) => {
        const { title } = await removeSection(
          tx,
          sections,
          sectionId,
          answers,
          user.id,
        );
        return { title };
      },
    );
  }

  /**
   * Runs a change holding the patient's row, so two people don't cross, and
   * logs what it returns: the title of the section and the personal data
   * that changed, never what was said in the interview.
   */
  private async change(
    patientId: string,
    admissionId: string,
    attempt: Attempt,
    run: (tx: Tx, view: View) => Promise<Saved>,
  ): Promise<PatientFormPage> {
    const { user } = attempt;
    const before = await this.authorize(patientId, admissionId, attempt, true);
    let saved: Saved;
    try {
      saved = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM patient WHERE id = ${patientId}::uuid FOR UPDATE`;
        // Their treatment may have been closed while waiting.
        const view = await this.view(tx, patientId, admissionId, user);
        if (!view?.canEdit) throw patientForbidden();
        return run(tx, view);
      });
    } catch (err) {
      // Someone else loaded the same DNI at that very moment.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw conflict('DNI_TAKEN');
      }
      throw err;
    }
    await this.log(patientId, before.admission, attempt, 'success', saved);
    const view = await this.view(this.prisma, patientId, admissionId, user);
    if (!view) throw patientForbidden();
    return this.pageOf(view, user);
  }

  /** The form, if they may see it (or edit it). If not, 403 and it's logged. */
  private async authorize(
    patientId: string,
    admissionId: string | undefined,
    attempt: Attempt,
    toEdit = false,
  ): Promise<View> {
    const { user } = attempt;
    const view = await this.view(this.prisma, patientId, admissionId, user);
    if (view && (!toEdit || view.canEdit)) return view;
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
      select: { id: true },
    });
    await this.log(patient?.id, view?.admission ?? null, attempt, 'denied');
    // As in the patient's page: a therapist can't learn who is a patient.
    throw !view && recordScopeOf(user) === 'all'
      ? notFound()
      : patientForbidden();
  }

  private async view(
    db: Tx,
    patientId: string,
    admissionId: string | undefined,
    user: SessionUser,
  ): Promise<View | null> {
    const formIds = await patientFormIds(db, user, patientId);
    const id = admissionId ?? formIds[0];
    if (!id || !formIds.includes(id)) return null;
    // One after the other: inside a transaction there's one connection.
    const patient = await db.patient.findUniqueOrThrow({
      where: { id: patientId },
      include: patientInclude,
    });
    const admission = await this.access.find(id, db);
    const answers = await this.access.answers(admission, db, { latest: true });
    const { assignedAt } = admission;
    const added = admission.addedSections.filter(
      (s) =>
        !s.removedAt &&
        // Added later: only for who did it, and Dirección (criterion 6).
        (s.createdAt <= assignedAt! ||
          s.createdById === user.id ||
          recordScopeOf(user) === 'all'),
    );
    return {
      patient,
      admission,
      formIds,
      answers,
      sections: [...admission.template.sections, ...added],
      canEdit:
        manages(user) ||
        patient.clinicalRecords.some((r) => !r.closedAt && treats(user, r)),
    };
  }

  private async pageOf(
    { patient, admission, formIds, sections, answers, canEdit }: View,
    user: SessionUser,
  ): Promise<PatientFormPage> {
    const forms = await this.prisma.admission.findMany({
      where: { id: { in: formIds } },
      orderBy: { assignedAt: 'desc' },
      select: {
        id: true,
        admittedOn: true,
        template: { select: { form: true } },
      },
    });
    const { person } = patient;
    const shown = shownSections(
      sections,
      valueOf(sections, answers, 'JUDICIAL') === 'true',
    );
    const locked = (q: Question) => LOCKED.includes(q.field) && !manages(user);
    return {
      patientId: patient.id,
      name: shownName(person),
      age:
        person.birthDate &&
        ageOn(isoDay(person.birthDate), centerDay(new Date())),
      admissionId: admission.id,
      form: admission.template.form,
      admittedOn: isoDay(admission.admittedOn),
      forms: forms.map((f) => ({
        admissionId: f.id,
        form: f.template.form,
        admittedOn: isoDay(f.admittedOn),
      })),
      canEdit,
      completedSections: shown.filter(
        (s) => statusOf(s, answers).state === 'COMPLETE',
      ).length,
      totalSections: shown.length,
      sections: shown.map((s) =>
        sectionItem(s, answers, { edit: canEdit, locked }),
      ),
    };
  }

  private refuseLocked(
    section: Section,
    changes: { questionId: string; entry: number; value: string | null }[],
    user: SessionUser,
  ): void {
    const problems = changes.flatMap(({ questionId, entry, value }) => {
      const question = section.questions.find((q) => q.id === questionId);
      if (!question || !LOCKED.includes(question.field)) return [];
      const key = Answers.key(questionId, entry);
      if (!manages(user)) return [[key, 'LOCKED']];
      // They were needed to assign a therapist: corrected, never emptied.
      return value === null ? [[key, 'REQUIRED']] : [];
    });
    if (problems.length > 0) throw invalid(Object.fromEntries(problems));
  }

  /** "Ya hay una persona con ese DNI" (criterion 10). */
  private async requireFreeDni(
    tx: Tx,
    patientId: string,
    sections: readonly Section[],
    answers: Answers,
  ): Promise<void> {
    const taken = await tx.person.count({
      where: {
        nationalId: valueOf(sections, answers, 'NATIONAL_ID'),
        NOT: { patient: { id: patientId } },
      },
    });
    if (taken > 0) throw conflict('DNI_TAKEN');
  }

  private async log(
    patientId: string | undefined,
    admission: FullAdmission | null,
    { user, origin, action }: Attempt,
    outcome: 'success' | 'denied',
    saved?: Saved,
  ): Promise<void> {
    await this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action,
      entity: 'admission',
      entityId: admission?.id,
      patientId,
      outcome,
      details: saved?.title,
      changes: saved?.changes,
    });
  }
}

import { Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import type { SessionUser } from '../auth/session-user.js';
import { addressLine } from '../common/address-line.js';
import { shownFirstName } from '../common/person-name.js';
import type {
  DiagnosisStatus,
  Prisma,
  SessionModality,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  actorOf,
  manages,
  notFound,
  patientForbidden,
  readableRecords,
  type RecordScope,
  recordScopeOf,
  viewsActivity,
} from './clinical-access.js';
import { ageOn, centerDay, isoDay, latenessOf } from './clinical-dates.js';
import { shownName } from './clinical-names.js';
import { patientFormIds } from './patient-forms.js';
import { dueAt, issuesCopies } from '../copies/copy-request.js';
import { grantedRecords, notEnded } from './record-readers.js';

/** A card of "Mis pacientes" (HU-20, criteria 5 to 9). */
export interface MyPatientCard {
  patientId: string;
  firstName: string;
  lastName: string;
  /** Session date of the last signed evolution ("Último registro"). */
  lastEvolutionDate: string | null;
  daysSinceLastEvolution: number | null;
  /** "⚠ Evolución atrasada". Always false in the closed tab. */
  overdue: boolean;
  /** "Evolución sin firmar", shown instead of the late alert (criterion 7). */
  hasDraft: boolean;
  /** "Cerrado el [fecha]"; null in the "En tratamiento" tab. */
  closedAt: string | null;
}

export interface MyPatients {
  inTreatment: MyPatientCard[];
  closed: MyPatientCard[];
}

/** A clinical record card on the patient page (HU-22, criterion 4). */
export interface RecordCard {
  id: string;
  /** The viewer treats them in this one: highlighted. */
  isOwn: boolean;
  area: string;
  therapistName: string;
  closedAt: string | null;
  /** Reason of the last closure; null while open. */
  closingReason: string | null;
  lastEvolutionDate: string | null;
  daysSinceLastEvolution: number | null;
  overdue: boolean;
  /** Only the treating therapist learns there is a draft (criterion 4). */
  hasDraft: boolean;
  /** When the copy someone asked for is due; only told to who issues it. */
  copyDueAt: string | null;
  /** The one in force; null: "a definir". */
  diagnosis: { status: DiagnosisStatus; text: string } | null;
}

/** A card of "Historias clínicas compartidas con vos" (HU-30, criterion 5). */
export interface PreviousRecordCard {
  id: string;
  area: string;
  therapistName: string;
  readableUntil: string;
}

/** A row of "Documentos" (HU-22, criterion 6). */
export interface PatientDocumentRow {
  id: string;
  title: string;
  documentType: string;
  fileName: string;
  mimeType: string;
  uploadedBy: string;
  uploadedAt: string;
  /** The type asks for signatures: show "Firmado" or "Pendiente de firma". */
  requiresSignature: boolean;
  /** Set once signed: "Firmado por [signedBy] el [signedAt]". */
  signedAt: string | null;
  signedBy: string | null;
}

/** GET /patients/:id (HU-22). */
export interface PatientPage {
  id: string;
  firstName: string;
  lastName: string;
  pronouns: string | null;
  age: number | null;
  nationalId: string | null;
  modality: SessionModality | null;
  healthInsurance: string | null;
  healthInsurancePlan: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  emergencyContact: {
    name: string;
    /** Empty if the admission didn't have it. */
    relationship: string;
    phone: string | null;
  } | null;
  /** "own": "Historia clínica" and "Mis pacientes"; "all": the plural and the registry. */
  scope: RecordScope;
  /** The viewer treats this patient: the breadcrumb goes to "Mis pacientes". */
  viewerTreats: boolean;
  /** "Ver cambios" (criterion 11, HU-32). */
  canViewActivity: boolean;
  /** "Ver ficha" (HU-16): there is one, and they may see it. */
  hasForm: boolean;
  /** "+ Abrir historia clínica" (HU-57): only Dirección. */
  canOpenRecord: boolean;
  clinicalRecords: RecordCard[];
  /** Of other therapists, that Dirección let the viewer read. */
  previousRecords: PreviousRecordCard[];
  documents: PatientDocumentRow[];
}

/** Last signed evolution of a record: the one that dates "Último registro". */
export const lastSignedEvolution = {
  where: { signatureId: { not: null } },
  orderBy: { sessionDate: 'desc' },
  take: 1,
  select: { sessionDate: true },
} satisfies Prisma.ClinicalRecord$evolutionsArgs;

/** Counts the draft in progress: at most one, the database makes sure. */
const draftCount = {
  select: {
    evolutions: { where: { signatureId: null, discardedAt: null } },
  },
} satisfies Prisma.ClinicalRecordCountOutputTypeDefaultArgs;

/**
 * The latest closure: the reason if the record is closed, when it was
 * reopened if it's open again.
 */
export const lastClosure = {
  orderBy: { closedAt: 'desc' },
  take: 1,
  select: { reason: true, reopenedAt: true },
} satisfies Prisma.ClinicalRecord$closuresArgs;

/** The day an open record was last reopened (HU-59). */
export const reopenedDay = (closures: { reopenedAt: Date | null }[]) =>
  closures[0]?.reopenedAt ? centerDay(closures[0].reopenedAt) : null;

@Injectable()
export class PatientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /**
   * "Mis pacientes" (HU-20): patients with a clinical record of the logged
   * in therapist. A patient with several records of theirs (two areas) is
   * one card: in treatment while any is open.
   */
  async myPatients(user: SessionUser, now = new Date()): Promise<MyPatients> {
    const today = centerDay(now);
    const records = await this.prisma.clinicalRecord.findMany({
      where: { therapistId: user.id },
      select: {
        patientId: true,
        openedAt: true,
        closedAt: true,
        patient: { select: { person: true } },
        evolutions: lastSignedEvolution,
        closures: lastClosure,
        _count: draftCount,
      },
    });

    interface Acc {
      card: MyPatientCard;
      open: boolean;
      daysWithoutEvolution: number;
    }
    const byPatient = new Map<string, Acc>();
    for (const r of records) {
      const lastEvolutionDate = r.evolutions[0]
        ? isoDay(r.evolutions[0].sessionDate)
        : null;
      const open = r.closedAt === null;
      const late = latenessOf(
        isoDay(r.openedAt),
        lastEvolutionDate,
        today,
        reopenedDay(r.closures),
      );
      const prev = byPatient.get(r.patientId);
      const acc: Acc = prev ?? {
        card: {
          patientId: r.patientId,
          firstName: shownFirstName(r.patient.person),
          lastName: r.patient.person.lastName,
          lastEvolutionDate: null,
          daysSinceLastEvolution: null,
          overdue: false,
          hasDraft: false,
          closedAt: null,
        },
        open: false,
        daysWithoutEvolution: -1,
      };
      if (
        lastEvolutionDate !== null &&
        (acc.card.lastEvolutionDate === null ||
          lastEvolutionDate > acc.card.lastEvolutionDate)
      ) {
        acc.card.lastEvolutionDate = lastEvolutionDate;
        acc.card.daysSinceLastEvolution = late.daysSinceLastEvolution;
      }
      if (open) {
        acc.open = true;
        acc.card.overdue ||= late.overdue;
        acc.card.hasDraft ||= r._count.evolutions > 0;
        acc.daysWithoutEvolution = Math.max(
          acc.daysWithoutEvolution,
          late.daysWithoutEvolution,
        );
      } else if (r.closedAt) {
        const closedAt = centerDay(r.closedAt);
        if (!acc.card.closedAt || closedAt > acc.card.closedAt) {
          acc.card.closedAt = closedAt;
        }
      }
      byPatient.set(r.patientId, acc);
    }

    const all = [...byPatient.values()];
    const byName = (a: MyPatientCard, b: MyPatientCard) =>
      `${a.firstName} ${a.lastName}`.localeCompare(
        `${b.firstName} ${b.lastName}`,
        'es',
      );
    // Late ones first, the latest at the top; then the oldest last record
    // first (HU-20, criterion 8). Both come down to "most days without an
    // evolution first".
    const inTreatment = all
      .filter((a) => a.open)
      .sort(
        (a, b) =>
          b.daysWithoutEvolution - a.daysWithoutEvolution ||
          byName(a.card, b.card),
      )
      .map((a) => ({ ...a.card, closedAt: null }));
    const closed = all
      .filter((a) => !a.open)
      .map((a) => ({ ...a.card, overdue: false }))
      .sort(
        (a, b) =>
          (b.closedAt ?? '').localeCompare(a.closedAt ?? '') || byName(a, b),
      );
    return { inTreatment, closed };
  }

  /** The patient page (HU-22). */
  async patientPage(
    id: string,
    user: SessionUser,
    origin: RequestOrigin,
    now = new Date(),
  ): Promise<PatientPage> {
    const scope = recordScopeOf(user);
    const readable = readableRecords(user);
    const patient =
      readable &&
      (await this.prisma.patient.findFirst({
        // A therapist's query only finds the patients they treat (criterion 8).
        where: {
          id,
          ...(scope === 'all' ? {} : { clinicalRecords: { some: readable } }),
        },
        include: {
          person: true,
          contacts: {
            // The first one of the form (HU-14, criterion 17).
            where: { isEmergencyContact: true, active: true },
            orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
            take: 1,
            include: { person: true },
          },
          clinicalRecords: {
            // A therapist's query never brings the records of other areas or
            // therapists (criterion 5): what isn't loaded can't leak.
            where: readable,
            include: {
              area: { select: { name: true } },
              therapist: { select: { person: true } },
              evolutions: lastSignedEvolution,
              _count: draftCount,
              closures: lastClosure,
              copyRequests: {
                where: { status: 'PENDING' },
                select: { createdAt: true },
              },
              diagnoses: {
                orderBy: { recordedAt: 'desc' },
                take: 1,
                select: { status: true, text: true },
              },
            },
          },
        },
      }));
    // When it's denied, only the id, for the activity log.
    const target =
      patient ??
      (await this.prisma.patient.findUnique({
        where: { id },
        select: { id: true },
      }));
    await this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action: 'patient_viewed',
      entity: 'patient',
      entityId: target?.id,
      patientId: target?.id,
      outcome: patient ? 'success' : 'denied',
    });
    if (!scope || !patient) {
      // A therapist gets the same answer for someone else's patient and for
      // an id that doesn't exist: they can't learn who is a patient.
      throw scope === 'all' ? notFound() : patientForbidden();
    }

    const viewerTreats = patient.clinicalRecords.some(
      (r) => r.therapistId === user.id,
    );
    const [documents, forms, previousRecords] = await Promise.all([
      this.visibleDocuments(
        patient.id,
        scope === 'all' ? 'all' : patient.clinicalRecords.map((r) => r.areaId),
      ),
      patientFormIds(this.prisma, user, patient.id),
      scope === 'all' ? [] : this.previousRecords(patient.id, user),
    ]);
    const today = centerDay(now);
    const clinicalRecords = patient.clinicalRecords
      .sort(
        (a, b) =>
          // Closed ones go last (criterion 4); the viewer's own ones first,
          // then by area (criterion 5).
          Number(a.closedAt !== null) - Number(b.closedAt !== null) ||
          Number(b.therapistId === user.id) -
            Number(a.therapistId === user.id) ||
          a.area.name.localeCompare(b.area.name, 'es'),
      )
      .map((r): RecordCard => {
        const lastEvolutionDate = r.evolutions[0]
          ? isoDay(r.evolutions[0].sessionDate)
          : null;
        const late = latenessOf(
          isoDay(r.openedAt),
          lastEvolutionDate,
          today,
          reopenedDay(r.closures),
        );
        return {
          id: r.id,
          isOwn: r.therapistId === user.id,
          area: r.area.name,
          therapistName: shownName(r.therapist.person),
          closedAt: r.closedAt ? centerDay(r.closedAt) : null,
          closingReason: r.closedAt ? (r.closures[0]?.reason ?? null) : null,
          lastEvolutionDate,
          daysSinceLastEvolution: late.daysSinceLastEvolution,
          overdue: r.closedAt === null && late.overdue,
          hasDraft:
            r.closedAt === null &&
            r.therapistId === user.id &&
            r._count.evolutions > 0,
          copyDueAt:
            issuesCopies(user) && r.copyRequests[0]
              ? dueAt(r.copyRequests[0].createdAt).toISOString()
              : null,
          diagnosis: r.diagnoses[0] ?? null,
        };
      });

    const person = patient.person;
    const contact = patient.contacts[0];
    return {
      id: patient.id,
      firstName: shownFirstName(person),
      lastName: person.lastName,
      pronouns: person.pronouns,
      age: person.birthDate ? ageOn(isoDay(person.birthDate), today) : null,
      nationalId: person.nationalId,
      modality: patient.modality,
      healthInsurance: patient.healthInsurance,
      healthInsurancePlan: patient.healthInsurancePlan,
      phone: person.phone,
      email: person.email,
      address: addressLine(person),
      emergencyContact: contact
        ? {
            name: shownName(contact.person),
            relationship: contact.relationship,
            phone: contact.person.phone,
          }
        : null,
      scope,
      viewerTreats,
      canViewActivity: viewsActivity(user),
      hasForm: forms.length > 0,
      canOpenRecord: manages(user),
      clinicalRecords,
      previousRecords,
      documents,
    };
  }

  private async previousRecords(
    patientId: string,
    user: SessionUser,
  ): Promise<PreviousRecordCard[]> {
    const rows = await this.prisma.clinicalRecord.findMany({
      where: { patientId, ...grantedRecords(user) },
      select: {
        id: true,
        area: { select: { name: true } },
        therapist: { select: { person: true } },
        accesses: {
          where: { readerId: user.id, ...notEnded() },
          select: { expiresOn: true },
        },
      },
    });
    return rows
      .map((r) => ({
        id: r.id,
        area: r.area.name,
        therapistName: shownName(r.therapist.person),
        readableUntil: isoDay(r.accesses[0]!.expiresOn),
      }))
      .sort((a, b) => a.area.localeCompare(b.area, 'es'));
  }

  /**
   * "Documentos" (HU-22, criterion 6). Dirección sees the whole folder. A
   * therapist sees the general ones and the ones of the areas where they
   * treat this patient; the filter is in the query, so a document of another
   * area never reaches the answer.
   */
  private async visibleDocuments(
    patientId: string,
    areaIds: 'all' | string[],
  ): Promise<PatientDocumentRow[]> {
    const rows = await this.prisma.document.findMany({
      where: {
        patientId,
        active: true,
        ...(areaIds === 'all'
          ? {}
          : { OR: [{ areaId: null }, { areaId: { in: areaIds } }] }),
      },
      orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
      include: {
        documentType: { select: { name: true, signers: true } },
        uploadedBy: true,
        signatures: {
          orderBy: { signedAt: 'desc' },
          take: 1,
          select: { signerName: true },
        },
      },
    });
    return rows.map((d) => ({
      id: d.id,
      title: d.title,
      documentType: d.documentType.name,
      fileName: d.fileName,
      mimeType: d.mimeType,
      uploadedBy: shownName(d.uploadedBy),
      uploadedAt: d.uploadedAt.toISOString(),
      requiresSignature: d.documentType.signers.length > 0,
      signedAt: d.signedAt?.toISOString() ?? null,
      signedBy: d.signedAt ? (d.signatures[0]?.signerName ?? null) : null,
    }));
  }
}

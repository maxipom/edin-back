import { ForbiddenException, Injectable } from '@nestjs/common';
import {
  ActivityLogService,
  type RequestOrigin,
} from '../activity-log/activity-log.service.js';
import { admissionAge, admissionName } from '../admissions/admission-form.js';
import type { PersonOption } from '../admissions/admissions-list.service.js';
import { PERMISSIONS } from '../auth/permissions.js';
import type { SessionUser } from '../auth/session-user.js';
import { ACTIVE_THERAPIST } from '../clinical-records/area-therapists.js';
import { actorOf, recordScopeOf } from '../clinical-records/clinical-access.js';
import {
  ageOn,
  centerDay,
  isoDay,
  latenessOf,
} from '../clinical-records/clinical-dates.js';
import { shownName } from '../clinical-records/clinical-names.js';
import {
  lastClosure,
  lastSignedEvolution,
  reopenedDay,
} from '../clinical-records/patients.service.js';
import { nameKey } from '../common/name-key.js';
import { shownPage } from '../common/pages.js';
import { dueAt, issuesCopies } from '../copies/copy-request.js';
import type {
  AdmissionForm,
  Prisma,
  SessionModality,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  PAGE_SIZE,
  type RegistrySearch,
  type RegistryTab,
} from './patient-registry.schemas.js';
import {
  byName,
  lastClosed,
  matches,
  matchesText,
  openRecords,
  type RegistryPerson,
  sortClosed,
  sortTreatment,
} from './registry-list.js';

/** What every row has. */
interface PersonRow {
  /** The patient or, in "En admisión", the admission. */
  id: string;
  name: string;
  age: number | null;
  nationalId: string | null;
  phone: string | null;
}

/** "En tratamiento" (HU-21, criterion 4): a line for each open record. */
export interface TreatmentRow extends PersonRow {
  modality: SessionModality | null;
  copyDueAt: string | null;
  records: {
    id: string;
    area: string;
    therapistName: string;
    therapistActive: boolean;
    daysSinceLastEvolution: number | null;
    overdue: boolean;
  }[];
}

/** "En admisión" (criterion 5). */
export interface AdmissionPersonRow extends PersonRow {
  modality: SessionModality;
  form: AdmissionForm;
  judicial: boolean;
  ready: boolean;
  completedSections: number;
  totalSections: number;
}

/** "Tratamiento cerrado" (criterion 6). */
export interface ClosedRow extends PersonRow {
  copyDueAt: string | null;
  area: string;
  therapistName: string;
  closedOn: string;
  /** "Ver motivo". */
  reason: string;
  closedByName: string;
}

export interface RegistryPage {
  /** With the filters, so each tab says how many it has. */
  counts: Record<RegistryTab, number>;
  /** The summary under the title: without filters. */
  totals: {
    inTreatment: number;
    overdue: number;
    pendingCopies: number;
    withoutTherapist: number;
  };
  /** The one given: the last one there is, if they asked for one after. */
  page: number;
  pageSize: number;
  treatment: TreatmentRow[];
  admission: AdmissionPersonRow[];
  closed: ClosedRow[];
}

export interface RegistryOptions {
  therapists: PersonOption[];
  areas: { id: string; name: string }[];
}

const patientSelect = {
  id: true,
  modality: true,
  person: true,
  copyRequests: { where: { status: 'PENDING' }, select: { askedAt: true } },
  clinicalRecords: {
    orderBy: [{ openedAt: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      areaId: true,
      therapistId: true,
      openedAt: true,
      closedAt: true,
      area: { select: { name: true } },
      therapist: { select: { person: true } },
      evolutions: lastSignedEvolution,
      closures: {
        ...lastClosure,
        select: {
          ...lastClosure.select,
          closedBy: { select: { person: true } },
        },
      },
    },
  },
} satisfies Prisma.PatientSelect;
type PatientRow = Prisma.PatientGetPayload<{ select: typeof patientSelect }>;

/**
 * "Registro general de pacientes" (HU-21). The state of a person depends on
 * all their records and admissions, so it's worked out here and not in the
 * query: a center has hundreds of patients, not millions.
 */
@Injectable()
export class PatientRegistryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activityLog: ActivityLogService,
  ) {}

  /**
   * It names everyone's therapist and shows contacts: besides the registry,
   * it takes seeing every record. Admisión and Secretaría hold only the
   * first permission.
   */
  async authorize(user: SessionUser, origin: RequestOrigin): Promise<void> {
    if (
      user.permissions.includes(PERMISSIONS.PATIENTS_REGISTRY) &&
      recordScopeOf(user) === 'all'
    ) {
      return;
    }
    await this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action: 'patient_registry_viewed',
      entity: 'patient',
      outcome: 'denied',
    });
    throw new ForbiddenException({ statusCode: 403, code: 'FORBIDDEN' });
  }

  /** Logged without what they searched for: it's a name or a DNI. */
  async search(
    search: RegistrySearch,
    user: SessionUser,
    origin: RequestOrigin,
    now = new Date(),
  ): Promise<RegistryPage> {
    const [patients, active, inProgress] = await Promise.all([
      this.prisma.patient.findMany({
        where: { clinicalRecords: { some: {} } },
        select: patientSelect,
      }),
      this.prisma.user.findMany({
        where: ACTIVE_THERAPIST,
        select: { id: true },
      }),
      this.prisma.admission.findMany({
        where: { assignedAt: null, closedAt: null },
        orderBy: [
          { ready: 'desc' },
          { admittedOn: 'asc' },
          { createdAt: 'asc' },
          { id: 'asc' },
        ],
        include: { template: { select: { form: true } } },
      }),
    ]);
    const activeIds = new Set(active.map((u) => u.id));
    const rows = new Map(patients.map((p) => [p.id, p]));
    const people = patients.map((p) =>
      toPerson(p, activeIds, issuesCopies(user), centerDay(now)),
    );

    // Each person is in only one tab, in this order (criterion 2). An
    // admission and a patient are the same person by their DNI.
    const treatment = people.filter((p) => openRecords(p).length > 0);
    const inTreatment = new Set(treatment.map((p) => p.nationalId));
    const admissions = inProgress
      .filter((a) => !a.nationalId || !inTreatment.has(a.nationalId))
      .map((a) => ({ ...a, name: admissionName(a) }));
    const inAdmission = new Set(admissions.map((a) => a.nationalId));
    const closed = people.filter(
      (p) =>
        openRecords(p).length === 0 &&
        (!p.nationalId || !inAdmission.has(p.nationalId)),
    );

    const found = {
      TREATMENT: treatment.filter((p) => matches(p, search)),
      // They have no area nor therapist yet: those filters don't apply.
      ADMISSION: admissions.filter(
        (a) =>
          matchesText(a, search.q) &&
          (!search.modality || a.modality === search.modality),
      ),
      CLOSED: closed.filter((p) => matches(p, search)),
    };
    const total = found[search.tab].length;
    const page = shownPage(search.page, PAGE_SIZE, total);
    const cut = <T>(tab: RegistryTab, all: () => T[]): T[] =>
      search.tab === tab
        ? all().slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
        : [];
    const personRow = (
      p: RegistryPerson,
    ): PersonRow & {
      copyDueAt: string | null;
    } => {
      const { person } = rows.get(p.patientId)!;
      return {
        id: p.patientId,
        name: p.name,
        age:
          person.birthDate && ageOn(isoDay(person.birthDate), centerDay(now)),
        nationalId: p.nationalId,
        phone: person.phone,
        copyDueAt: p.copyDueAt && p.copyDueAt.toISOString(),
      };
    };

    const admission = await this.admissionRows(
      cut('ADMISSION', () => {
        const all = found.ADMISSION;
        if (search.sort === 'NAME') return all.sort(byName);
        return search.sort === 'OLDEST'
          ? all.sort((a, b) => +a.admittedOn - +b.admittedOn)
          : all;
      }),
    );
    await this.activityLog.recordBestEffort({
      ...actorOf(user, origin),
      action: 'patient_registry_viewed',
      entity: 'patient',
      outcome: 'success',
    });
    return {
      counts: {
        TREATMENT: found.TREATMENT.length,
        ADMISSION: found.ADMISSION.length,
        CLOSED: found.CLOSED.length,
      },
      totals: {
        inTreatment: treatment.length,
        overdue: count(treatment, (p) => openRecords(p).some((r) => r.overdue)),
        pendingCopies: count(people, (p) => p.copyDueAt !== null),
        withoutTherapist: count(treatment, (p) =>
          openRecords(p).some((r) => !r.therapistActive),
        ),
      },
      page,
      pageSize: PAGE_SIZE,
      treatment: cut('TREATMENT', () =>
        sortTreatment(found.TREATMENT, search.sort),
      ).map((p) => ({
        ...personRow(p),
        modality: p.modality,
        records: openRecords(p).map((r) => ({
          id: r.id,
          area: r.area,
          therapistName: r.therapistName,
          therapistActive: r.therapistActive,
          daysSinceLastEvolution: r.daysSinceLastEvolution,
          overdue: r.overdue,
        })),
      })),
      admission,
      closed: cut('CLOSED', () => sortClosed(found.CLOSED, search)).map((p) => {
        const last = lastClosed(p, search)!;
        return {
          ...personRow(p),
          area: last.area,
          therapistName: last.therapistName,
          closedOn: last.closedOn!,
          reason: last.closure?.reason ?? '',
          closedByName: last.closure?.byName ?? '',
        };
      }),
    };
  }

  /** For the filters: also who no longer treats, but has records. */
  async options(): Promise<RegistryOptions> {
    const [therapists, areas] = await Promise.all([
      this.prisma.user.findMany({
        where: { OR: [ACTIVE_THERAPIST, { clinicalRecords: { some: {} } }] },
        select: { id: true, person: true },
      }),
      this.prisma.area.findMany({
        where: { OR: [{ active: true }, { clinicalRecords: { some: {} } }] },
        select: { id: true, name: true },
      }),
    ]);
    return {
      therapists: therapists
        .map((t) => ({ id: t.id, name: shownName(t.person) }))
        .sort(byName),
      areas: areas.sort(byName),
    };
  }

  private async admissionRows(
    admissions: (Prisma.AdmissionGetPayload<{
      include: { template: { select: { form: true } } };
    }> & { name: string })[],
  ): Promise<AdmissionPersonRow[]> {
    if (admissions.length === 0) return [];
    const phones = await this.prisma.admissionAnswer.findMany({
      where: {
        admissionId: { in: admissions.map((a) => a.id) },
        question: { field: 'PHONE' },
      },
      orderBy: { answeredAt: 'desc' },
      // The answer in force of each one.
      distinct: ['admissionId'],
      select: { admissionId: true, value: true },
    });
    const phoneOf = new Map(phones.map((p) => [p.admissionId, p.value]));
    return admissions.map((a) => ({
      id: a.id,
      name: a.name,
      age: admissionAge(a.birthDate),
      nationalId: a.nationalId,
      phone: phoneOf.get(a.id) ?? null,
      modality: a.modality,
      form: a.template.form,
      judicial: a.judicial,
      ready: a.ready,
      completedSections: a.completedSections,
      totalSections: a.totalSections,
    }));
  }
}

function toPerson(
  p: PatientRow,
  activeTherapists: ReadonlySet<string>,
  /** Copies are told only to who issues them. */
  withCopies: boolean,
  today: string,
): RegistryPerson {
  const { person } = p;
  const [copy] = p.copyRequests;
  return {
    patientId: p.id,
    name: shownName(person),
    searchKey: nameKey(
      `${person.firstName} ${person.preferredName ?? ''} ${person.lastName}`,
    ),
    nationalId: person.nationalId,
    modality: p.modality,
    copyDueAt: withCopies && copy ? dueAt(copy.askedAt) : null,
    records: p.clinicalRecords.map((r) => {
      const [evolution] = r.evolutions;
      const [closure] = r.closures;
      const late = latenessOf(
        isoDay(r.openedAt),
        evolution ? isoDay(evolution.sessionDate) : null,
        today,
        reopenedDay(r.closures),
      );
      return {
        id: r.id,
        areaId: r.areaId,
        area: r.area.name,
        therapistId: r.therapistId,
        therapistName: shownName(r.therapist.person),
        therapistActive: activeTherapists.has(r.therapistId),
        closedAt: r.closedAt,
        closedOn: r.closedAt && centerDay(r.closedAt),
        closure: closure
          ? {
              reason: closure.reason,
              byName: shownName(closure.closedBy.person),
            }
          : null,
        daysSinceLastEvolution: late.daysSinceLastEvolution,
        daysWithoutEvolution: late.daysWithoutEvolution,
        overdue: r.closedAt === null && late.overdue,
      };
    }),
  };
}

const count = <T>(items: readonly T[], is: (item: T) => boolean) =>
  items.filter(is).length;

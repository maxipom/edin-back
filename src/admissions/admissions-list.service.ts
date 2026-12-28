import { Injectable } from '@nestjs/common';
import type { SessionUser } from '../auth/session-user.js';
import { canRead } from '../clinical-records/clinical-access.js';
import { centerDay, isoDay } from '../clinical-records/clinical-dates.js';
import { shownName } from '../clinical-records/clinical-names.js';
import { nameKey } from '../common/name-key.js';
import { shownPage } from '../common/pages.js';
import type { AdmissionForm, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { admissionAge, admissionName, oneLine } from './admission-form.js';
import {
  type AdmissionSort,
  type AdmissionTab,
  PAGE_SIZE,
  type SearchInput,
} from './admissions.schemas.js';
import { REGISTERS_ADMISSIONS } from './admissions.service.js';

/** A row of "Admisiones" (HU-15, criteria 6 to 8). */
export interface AdmissionRow {
  id: string;
  name: string;
  age: number | null;
  form: AdmissionForm;
  judicial: boolean;
  admittedOn: string;
  /** The beginning of "Motivo de consulta"; null if it's blank. */
  reason: string | null;
  inChargeName: string;
  ready: boolean;
  completedSections: number;
  totalSections: number;
  /** Tab "Iniciaron tratamiento". */
  started: {
    therapistName: string;
    area: string;
    on: string;
    /** Only for those who may open the patient's page. */
    patientId: string | null;
  } | null;
  /** Tab "No iniciaron". */
  closed: { reason: string; byName: string; on: string } | null;
}

export interface AdmissionList {
  /** With the filters, so each tab says how many it has. */
  counts: Record<AdmissionTab, number>;
  /** Without filters: "[N] en curso · [N] listas para asignar terapeuta". */
  totals: { inProgress: number; ready: number };
  /** The one shown: the last one if they asked for a later one. */
  page: number;
  pageSize: number;
  rows: AdmissionRow[];
}

export interface PersonOption {
  id: string;
  name: string;
}

/** For the filters and "Nueva admisión". */
export interface AdmissionOptions {
  /** The center's day, "YYYY-MM-DD": the date of a new one. */
  today: string;
  /** Who's asking: in charge unless they choose someone else. */
  me: string;
  /** Who can be in charge of a new one. */
  inCharge: PersonOption[];
  /** Also who no longer can, but has admissions: for the filter. */
  filterInCharge: PersonOption[];
}

const IN_TAB: Record<AdmissionTab, Prisma.AdmissionWhereInput> = {
  IN_PROGRESS: { assignedAt: null, closedAt: null },
  STARTED: { assignedAt: { not: null } },
  CLOSED: { closedAt: { not: null } },
};

type Order = Prisma.AdmissionOrderByWithRelationInput[];

/** `id` at the end: always the same order between two equal ones. */
const ORDER: Record<AdmissionTab, Record<AdmissionSort, Order>> = {
  IN_PROGRESS: {
    // Ready ones first, then the oldest (criterion 6).
    PRIORITY: [
      { ready: 'desc' },
      { admittedOn: 'asc' },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
    NAME: [{ searchKey: 'asc' }, { id: 'asc' }],
    OLDEST: [{ admittedOn: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  },
  STARTED: {
    PRIORITY: [{ assignedAt: 'desc' }, { id: 'asc' }],
    NAME: [{ searchKey: 'asc' }, { id: 'asc' }],
    OLDEST: [{ assignedAt: 'asc' }, { id: 'asc' }],
  },
  CLOSED: {
    PRIORITY: [{ closedAt: 'desc' }, { id: 'asc' }],
    NAME: [{ searchKey: 'asc' }, { id: 'asc' }],
    OLDEST: [{ closedAt: 'asc' }, { id: 'asc' }],
  },
};

/** What fits in the row; the rest is in the admission. */
const REASON_LENGTH = 160;

/** "Admisiones" (HU-15). */
@Injectable()
export class AdmissionsListService {
  constructor(private readonly prisma: PrismaService) {}

  async search(input: SearchInput, user: SessionUser): Promise<AdmissionList> {
    const filters = filtersOf(input);
    const count = (...where: Prisma.AdmissionWhereInput[]) =>
      this.prisma.admission.count({ where: { AND: where } });
    const [inProgress, started, closed, allInProgress, ready] =
      await Promise.all([
        count(filters, IN_TAB.IN_PROGRESS),
        count(filters, IN_TAB.STARTED),
        count(filters, IN_TAB.CLOSED),
        count(IN_TAB.IN_PROGRESS),
        count(IN_TAB.IN_PROGRESS, { ready: true }),
      ]);
    const counts = {
      IN_PROGRESS: inProgress,
      STARTED: started,
      CLOSED: closed,
    };
    const page = shownPage(input.page, PAGE_SIZE, counts[input.tab]);
    const found = await this.prisma.admission.findMany({
      where: { AND: [filters, IN_TAB[input.tab]] },
      orderBy: ORDER[input.tab][input.sort],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: {
        template: { select: { form: true } },
        inCharge: { select: { person: true } },
        clinicalRecord: {
          select: {
            therapistId: true,
            therapist: { select: { person: true } },
            area: { select: { name: true } },
          },
        },
        closures: {
          orderBy: { closedAt: 'desc' },
          take: 1,
          include: { closedBy: { select: { person: true } } },
        },
      },
    });
    const reasons =
      input.tab === 'IN_PROGRESS'
        ? await this.reasonsOf(found.map((a) => a.id))
        : new Map<string, string | null>();
    return {
      counts,
      totals: { inProgress: allInProgress, ready },
      page,
      pageSize: PAGE_SIZE,
      rows: found.map((a): AdmissionRow => {
        const record = a.clinicalRecord;
        const closure = a.closures[0];
        return {
          id: a.id,
          name: admissionName(a),
          age: admissionAge(a.birthDate),
          form: a.template.form,
          judicial: a.judicial,
          admittedOn: isoDay(a.admittedOn),
          reason: reasons.get(a.id) ?? null,
          inChargeName: shownName(a.inCharge.person),
          ready: a.ready,
          completedSections: a.completedSections,
          totalSections: a.totalSections,
          started:
            a.assignedAt && record
              ? {
                  therapistName: shownName(record.therapist.person),
                  area: record.area.name,
                  on: centerDay(a.assignedAt),
                  patientId: canRead(user, record) ? a.patientId : null,
                }
              : null,
          closed:
            a.closedAt && closure
              ? {
                  reason: closure.reason,
                  byName: shownName(closure.closedBy.person),
                  on: centerDay(a.closedAt),
                }
              : null,
        };
      }),
    };
  }

  /**
   * "Ya hay una admisión en curso de [nombre] desde el [fecha]" (HU-14,
   * criterion 2): warns while creating, doesn't stop.
   */
  async sameName(
    fullName: string,
  ): Promise<{ name: string; admittedOn: string } | null> {
    const key = nameKey(fullName);
    if (!key) return null;
    const candidates = await this.prisma.admission.findMany({
      where: { ...IN_TAB.IN_PROGRESS, searchKey: { startsWith: key } },
      orderBy: { admittedOn: 'desc' },
    });
    const same = candidates.find((a) => nameKey(a.fullName) === key);
    return same
      ? { name: admissionName(same), admittedOn: isoDay(same.admittedOn) }
      : null;
  }

  async options(user: SessionUser): Promise<AdmissionOptions> {
    const select = { id: true, person: true, status: true } as const;
    const [inCharge, filterInCharge] = await Promise.all([
      this.prisma.user.findMany({ where: REGISTERS_ADMISSIONS, select }),
      this.prisma.user.findMany({
        where: {
          OR: [REGISTERS_ADMISSIONS, { admissionsInCharge: { some: {} } }],
        },
        select,
      }),
    ]);
    const optionsOf = (users: typeof inCharge): PersonOption[] =>
      users
        .map((u) => ({ id: u.id, name: shownName(u.person) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return {
      today: centerDay(new Date()),
      me: user.id,
      inCharge: optionsOf(inCharge),
      filterInCharge: optionsOf(filterInCharge),
    };
  }

  private async reasonsOf(
    admissionIds: string[],
  ): Promise<Map<string, string | null>> {
    const rows = await this.prisma.admissionAnswer.findMany({
      where: {
        admissionId: { in: admissionIds },
        question: { field: 'REASON' },
      },
      orderBy: { answeredAt: 'desc' },
      // The answer in force of each one.
      distinct: ['admissionId'],
      select: { admissionId: true, value: true },
    });
    return new Map(
      rows.map((r) => [
        r.admissionId,
        r.value && oneLine(r.value).slice(0, REASON_LENGTH),
      ]),
    );
  }
}

function filtersOf({
  q,
  form,
  inChargeId,
}: SearchInput): Prisma.AdmissionWhereInput {
  // Every word, in any order: "paredes lu" finds Lucía Paredes.
  const words = nameKey(q).split(' ').filter(Boolean);
  // "30.123" finds the DNI 30123456.
  const number = q.replace(/[.\s]/g, '');
  return {
    ...(words.length > 0
      ? {
          OR: [
            { AND: words.map((word) => ({ searchKey: { contains: word } })) },
            ...(/^\d+$/.test(number)
              ? [{ nationalId: { contains: number } }]
              : []),
          ],
        }
      : {}),
    ...(form === 'JUDICIAL' ? { judicial: true } : {}),
    ...(form === 'ADULT' || form === 'CHILD' ? { template: { form } } : {}),
    ...(inChargeId ? { inChargeId } : {}),
  };
}

import { Injectable } from '@nestjs/common';
import type { SessionUser } from '../auth/session-user.js';
import { canRead } from '../clinical-records/clinical-access.js';
import { centerDay, isoDay } from '../clinical-records/clinical-dates.js';
import { shownName } from '../clinical-records/clinical-names.js';
import { nameKey } from '../common/name-key.js';
import type { AdmissionForm, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { admissionAge, admissionName, oneLine } from './admission-form.js';
import type { AdmissionTab, SearchInput } from './admissions.schemas.js';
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
  rows: AdmissionRow[];
  hasMore: boolean;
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

const ORDER: Record<AdmissionTab, Prisma.AdmissionOrderByWithRelationInput[]> =
  {
    // Ready ones first, then the oldest (criterion 6). `id`: always the same
    // order between two equal ones.
    IN_PROGRESS: [
      { ready: 'desc' },
      { admittedOn: 'asc' },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
    STARTED: [{ assignedAt: 'desc' }, { id: 'asc' }],
    CLOSED: [{ closedAt: 'desc' }, { id: 'asc' }],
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
    const [inProgress, started, closed, allInProgress, ready, found] =
      await Promise.all([
        count(filters, IN_TAB.IN_PROGRESS),
        count(filters, IN_TAB.STARTED),
        count(filters, IN_TAB.CLOSED),
        count(IN_TAB.IN_PROGRESS),
        count(IN_TAB.IN_PROGRESS, { ready: true }),
        this.prisma.admission.findMany({
          where: { AND: [filters, IN_TAB[input.tab]] },
          orderBy: ORDER[input.tab],
          // One more, to know if there are more.
          take: input.limit + 1,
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
        }),
      ]);
    const page = found.slice(0, input.limit);
    const reasons =
      input.tab === 'IN_PROGRESS'
        ? await this.reasonsOf(page.map((a) => a.id))
        : new Map<string, string | null>();
    return {
      counts: { IN_PROGRESS: inProgress, STARTED: started, CLOSED: closed },
      totals: { inProgress: allInProgress, ready },
      hasMore: found.length > input.limit,
      rows: page.map((a): AdmissionRow => {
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

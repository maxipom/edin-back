import { Injectable } from '@nestjs/common';
import type { SessionUser } from '../auth/session-user.js';
import { shownFirstName } from '../common/person-name.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { centerDay, isoDay, latenessOf } from './clinical-dates.js';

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

/** Last signed evolution of a record: the one that dates "Último registro". */
const lastSignedEvolution = {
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

@Injectable()
export class PatientsService {
  constructor(private readonly prisma: PrismaService) {}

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
      const late = latenessOf(isoDay(r.openedAt), lastEvolutionDate, today);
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
}

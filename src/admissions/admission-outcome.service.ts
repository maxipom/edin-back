import { Injectable } from '@nestjs/common';
import type { RequestOrigin } from '../activity-log/activity-log.service.js';
import { PERMISSIONS } from '../auth/permissions.js';
import type { SessionUser } from '../auth/session-user.js';
import { conflict } from '../clinical-records/clinical-access.js';
import { centerDay } from '../clinical-records/clinical-dates.js';
import { shownName } from '../clinical-records/clinical-names.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AdmissionAccessService,
  requireInProgress,
  type Tx,
} from './admission-access.service.js';
import {
  type Answers,
  type Section,
  splitFullName,
  summaryOf,
  valueOf,
} from './admission-form.js';
import type { AssignInput, CloseInput } from './admissions.schemas.js';
import {
  findDuplicate,
  findKnownPerson,
  insuranceLine,
  readGroup,
} from './known-person.js';

/** GET /admissions/assignment-options (HU-17, criteria 2 and 3). */
export interface AreaTherapists {
  id: string;
  name: string;
  therapists: {
    id: string;
    firstName: string;
    lastName: string;
    /** Open clinical records, in any area: "[N] pacientes". */
    patients: number;
  }[];
}

const ACTIVE_THERAPIST = {
  status: 'ACTIVE',
  roles: {
    some: {
      role: {
        active: true,
        permissions: { some: { permission: 'RECORDS_TREAT' } },
      },
    },
  },
} satisfies Prisma.UserWhereInput;

/** How an admission ends, or goes on: HU-17, HU-18 and HU-19. */
@Injectable()
export class AdmissionOutcomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AdmissionAccessService,
  ) {}

  /** Every active area; fewest patients first, then by last name. */
  async assignmentOptions(): Promise<AreaTherapists[]> {
    const areas = await this.prisma.area.findMany({
      where: { active: true },
      include: {
        users: {
          where: { user: ACTIVE_THERAPIST },
          select: {
            user: {
              select: {
                id: true,
                person: true,
                _count: {
                  select: { clinicalRecords: { where: { closedAt: null } } },
                },
              },
            },
          },
        },
      },
    });
    return areas
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      .map((area) => ({
        id: area.id,
        name: area.name,
        therapists: area.users
          .map(({ user }) => ({
            id: user.id,
            firstName: user.person.preferredName ?? user.person.firstName,
            lastName: user.person.lastName,
            patients: user._count.clinicalRecords,
          }))
          .sort(
            (a, b) =>
              a.patients - b.patients ||
              a.lastName.localeCompare(b.lastName, 'es') ||
              a.firstName.localeCompare(b.firstName, 'es'),
          ),
      }));
  }

  /**
   * "Asignar terapeuta" (HU-17): creates the patient (or finds them, if they
   * already are one), opens the clinical record and freezes the admission.
   * One transaction: all of it or nothing.
   */
  async assign(
    id: string,
    { areaId, therapistId }: AssignInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const { area, therapist } = await this.access.change(
      id,
      async (tx, admission) => {
        requireInProgress(admission);
        const { sections } = admission.template;
        const answers = await this.access.answers(admission, tx);
        const { ready, nationalId } = summaryOf(sections, answers);
        if (!ready || !nationalId) throw conflict('NOT_READY');

        // The list they chose from may be old by now.
        const [area, therapist] = await Promise.all([
          tx.area.findFirst({ where: { id: areaId, active: true } }),
          tx.user.findFirst({
            where: {
              id: therapistId,
              ...ACTIVE_THERAPIST,
              areas: { some: { areaId } },
            },
            select: { person: true },
          }),
        ]);
        if (!area || !therapist) throw conflict('THERAPIST_UNAVAILABLE');

        // They became a patient after the DNI was loaded here.
        if (!admission.personConfirmed) {
          const known = await findKnownPerson(tx, nationalId, id);
          if (known) {
            const { data: _, ...shown } = known;
            throw conflict('KNOWN_PERSON', { ...shown });
          }
        }

        const patientId = await savePatient(
          tx,
          sections,
          answers,
          nationalId,
          admission.modality,
        );
        const taken = await tx.clinicalRecord.findFirst({
          where: { patientId, areaId, closedAt: null },
          select: { id: true, therapist: { select: { person: true } } },
        });
        if (taken) {
          // Who treats them is only for Dirección (HU-62, criterion 10).
          throw conflict(
            'AREA_TAKEN',
            user.permissions.includes(PERMISSIONS.RECORDS_VIEW_ALL)
              ? {
                  clinicalRecordId: taken.id,
                  area: area.name,
                  therapistName: shownName(taken.therapist.person),
                }
              : {},
          );
        }
        const now = new Date();
        const record = await tx.clinicalRecord.create({
          data: {
            patientId,
            therapistId,
            areaId,
            openedAt: new Date(centerDay(now)),
          },
        });
        await tx.admission.update({
          where: { id },
          data: {
            assignedAt: now,
            assignedById: user.id,
            patientId,
            clinicalRecordId: record.id,
          },
        });
        return { area, therapist };
      },
    );
    await this.access.log(
      await this.access.find(id),
      user,
      origin,
      'patient_assigned',
      `${area.name} · ${shownName(therapist.person)}`,
    );
  }

  /** "Cerrar admisión" (HU-18): they didn't start. The form stays as it is. */
  async close(
    id: string,
    { reason }: CloseInput,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const admission = await this.access.change(id, async (tx, found) => {
      requireInProgress(found);
      const closedAt = new Date();
      await tx.admissionClosure.create({
        data: { admissionId: id, reason, closedById: user.id, closedAt },
      });
      await tx.admission.update({ where: { id }, data: { closedAt } });
      return found;
    });
    await this.access.log(admission, user, origin, 'admission_closed');
  }

  /**
   * "Reactivar admisión" (HU-19): goes on where it was. It keeps who was in
   * charge, unless their access was disabled: then, who reactivates it.
   */
  async reactivate(
    id: string,
    user: SessionUser,
    origin: RequestOrigin,
  ): Promise<void> {
    const admission = await this.access.change(id, async (tx, found) => {
      if (found.assignedAt) throw conflict('ADMISSION_STARTED');
      if (!found.closedAt) throw conflict('ALREADY_OPEN');
      const duplicate =
        found.nationalId && (await findDuplicate(tx, found.nationalId, id));
      if (duplicate) throw conflict('DUPLICATE_ADMISSION', { ...duplicate });
      const inCharge = await tx.user.findUniqueOrThrow({
        where: { id: found.inChargeId },
        select: { status: true },
      });
      await tx.admissionClosure.updateMany({
        where: { admissionId: id, reactivatedAt: null },
        data: { reactivatedAt: new Date(), reactivatedById: user.id },
      });
      await tx.admission.update({
        where: { id },
        data: {
          closedAt: null,
          ...(inCharge.status === 'ACTIVE' ? {} : { inChargeId: user.id }),
        },
      });
      return found;
    });
    await this.access.log(admission, user, origin, 'admission_reactivated');
  }
}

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
async function savePatient(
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

  // The contacts of this form replace the previous ones, which stay inactive.
  const emergency = readGroup(sections, answers, 'EMERGENCY_CONTACT').map(
    (c) => ({
      name: c.CONTACT_NAME,
      relationship: c.CONTACT_RELATIONSHIP,
      phone: c.CONTACT_PHONE,
      address: c.CONTACT_ADDRESS,
      flag: { isEmergencyContact: true },
    }),
  );
  const guardians = readGroup(sections, answers, 'LEGAL_GUARDIAN').map((g) => ({
    name: g.GUARDIAN_NAME,
    relationship: g.GUARDIAN_RELATIONSHIP,
    phone: g.GUARDIAN_PHONE,
    address: null,
    flag: { isLegalGuardian: true },
  }));
  await tx.patientContact.updateMany({
    where: {
      patientId: patient.id,
      active: true,
      // The adult form doesn't ask for guardians: the ones they had stay.
      ...(guardians.length === 0 ? { isLegalGuardian: false } : {}),
    },
    data: { active: false },
  });
  for (const [position, contact] of [...emergency, ...guardians].entries()) {
    await tx.patientContact.create({
      data: {
        ...contact.flag,
        position,
        relationship: contact.relationship ?? '',
        patient: { connect: { id: patient.id } },
        person: {
          create: {
            ...contactName(contact.name ?? ''),
            phone: contact.phone ?? null,
            address: contact.address ?? null,
          },
        },
      },
    });
  }
  return patient.id;
}

/** A contact may be loaded with one name only: "Marta". */
const contactName = (name: string) =>
  name.includes(' ') ? splitFullName(name) : { firstName: name, lastName: '' };

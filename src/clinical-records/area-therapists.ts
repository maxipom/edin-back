import type { Prisma } from '../generated/prisma/client.js';

/** An area and who can treat someone in it (HU-17, criteria 2 and 3; HU-57). */
export interface AreaTherapists {
  id: string;
  name: string;
  therapists: {
    id: string;
    firstName: string;
    lastName: string;
    /** In treatment with them, in any area: "[N] pacientes". */
    patients: number;
  }[];
}

type Db = Pick<Prisma.TransactionClient, 'area' | 'user'>;

/** Active, with an active role that treats patients. */
export const ACTIVE_THERAPIST = {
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

/** Every active area; fewest patients first, then by last name. */
export async function areasWithTherapists(db: Db): Promise<AreaTherapists[]> {
  const areas = await db.area.findMany({
    where: { active: true },
    include: {
      users: {
        where: { user: ACTIVE_THERAPIST },
        select: {
          user: {
            select: {
              id: true,
              person: true,
              clinicalRecords: {
                where: { closedAt: null },
                // Someone treated in two areas is one patient.
                distinct: ['patientId'],
                select: { patientId: true },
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
          patients: user.clinicalRecords.length,
        }))
        .sort(
          (a, b) =>
            a.patients - b.patients ||
            a.lastName.localeCompare(b.lastName, 'es') ||
            a.firstName.localeCompare(b.firstName, 'es'),
        ),
    }));
}

/** The chosen ones, unless the list they came from is old by now. */
export async function findTherapistOf(
  db: Db,
  areaId: string,
  therapistId: string,
) {
  const area = await db.area.findFirst({ where: { id: areaId, active: true } });
  const therapist = await db.user.findFirst({
    where: {
      id: therapistId,
      ...ACTIVE_THERAPIST,
      areas: { some: { areaId } },
    },
    select: { person: true },
  });
  return area && therapist && { area, therapist };
}

/**
 * Test data for local development. DO NOT run in production.
 *
 *   npm run db:seed
 *
 * Idempotent: it can be run again whenever needed, and it also resets the
 * test users' password and unlocks them (handy while "Forgot my password"
 * doesn't exist yet).
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import * as argon2 from 'argon2';
import {
  PrismaClient,
  type UserStatus,
} from '../src/generated/prisma/client.js';
import { seedAdmissions, seedPatientForms } from './seed-admissions.js';
import { seedClinicalRecords, seedCopyRequest } from './seed-clinical.js';

if (process.env['NODE_ENV'] === 'production') {
  throw new Error('The test seed must not run in production.');
}

const PASSWORD = process.env['SEED_PASSWORD'] ?? 'Edin-Prueba-2026';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] }),
});

// Initial clinical areas (HU-02). Data, so in Spanish.
const AREAS = [
  'Psicología',
  'Psicopedagogía',
  'Neurocognitiva',
  'Orientación familiar',
] as const;

const USERS: {
  email: string;
  firstName: string;
  lastName: string;
  status: UserStatus;
  roles: string[];
  areas?: string[];
}[] = [
  {
    email: 'direccion@edin.test',
    firstName: 'Sofía',
    lastName: 'Medina',
    status: 'ACTIVE',
    roles: ['Dirección', 'Terapeuta'],
  },
  {
    email: 'terapeuta@edin.test',
    firstName: 'Tomás',
    lastName: 'Ríos',
    status: 'ACTIVE',
    roles: ['Terapeuta'],
    areas: ['Psicología'],
  },
  {
    email: 'admision@edin.test',
    firstName: 'Inés',
    lastName: 'Molina',
    status: 'ACTIVE',
    roles: ['Admisión'],
  },
  {
    email: 'coordinacion@edin.test',
    firstName: 'Julián',
    lastName: 'Méndez',
    status: 'ACTIVE',
    roles: ['Coordinación'],
  },
  {
    email: 'deshabilitado@edin.test',
    firstName: 'Laura',
    lastName: 'Paz',
    status: 'DISABLED',
    roles: ['Terapeuta'],
    areas: ['Orientación familiar'],
  },
  {
    email: 'invitada@edin.test',
    firstName: 'Clara',
    lastName: 'Sosa',
    status: 'INVITATION_PENDING',
    roles: ['Terapeuta'],
  },
];

async function main() {
  // The base roles come with the HU-10 migration: only their ids are read here.
  const roleIds = new Map(
    (await prisma.role.findMany({ select: { id: true, name: true } })).map(
      (r) => [r.name, r.id],
    ),
  );

  const areaIds = new Map<string, string>();
  for (const name of AREAS) {
    // The HU-13 migration creates the initial areas.
    const { id } = await prisma.area.findUniqueOrThrow({ where: { name } });
    areaIds.set(name, id);
  }

  const passwordHash = await argon2.hash(PASSWORD);
  for (const u of USERS) {
    const access = {
      status: u.status,
      // A pending invitation has no password yet.
      passwordHash: u.status === 'INVITATION_PENDING' ? null : passwordHash,
      failedAttempts: 0,
      passwordLockedAt: null,
      signingFailedAttempts: 0,
      signingLockedAt: null,
    };
    const user = await prisma.user.upsert({
      where: { email: u.email },
      update: access,
      create: {
        email: u.email,
        ...access,
        person: { create: { firstName: u.firstName, lastName: u.lastName } },
      },
    });
    for (const roleName of u.roles) {
      const roleId = roleIds.get(roleName);
      if (!roleId) throw new Error(`Unknown role: ${roleName}`);
      await prisma.userRole.upsert({
        where: { userId_roleId: { userId: user.id, roleId } },
        update: {},
        create: { userId: user.id, roleId },
      });
    }
    for (const areaName of u.areas ?? []) {
      const areaId = areaIds.get(areaName);
      if (!areaId) throw new Error(`Unknown area: ${areaName}`);
      await prisma.userArea.upsert({
        where: { userId_areaId: { userId: user.id, areaId } },
        update: {},
        create: { userId: user.id, areaId },
      });
    }
    console.log(`✔ ${u.email} (${u.status.toLowerCase()})`);
  }
  await seedClinicalRecords(prisma);
  await seedCopyRequest(prisma);
  await seedAdmissions(prisma);
  await seedPatientForms(prisma);
  console.log(`Test users' password: ${PASSWORD}`);
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}

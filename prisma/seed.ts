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

if (process.env['NODE_ENV'] === 'production') {
  throw new Error('The test seed must not run in production.');
}

const PASSWORD = process.env['SEED_PASSWORD'] ?? 'Edin-Prueba-2026';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] }),
});

// Roles with their home page (HU-01, criterion 11). Priority: lower = broader
// scope. Role names are data shown to users, so they stay in Spanish.
// Secretaría will be added once its home page is defined. Coordinación starts
// on Equipo, the only screen it has for now (HU-05).
const ROLES = [
  { name: 'Dirección', priority: 1, homePath: '/dashboard' },
  { name: 'Coordinación', priority: 2, homePath: '/team' },
  { name: 'Terapeuta', priority: 3, homePath: '/my-patients' },
] as const;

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
  const roleIds = new Map<string, string>();
  for (const role of ROLES) {
    const { id } = await prisma.role.upsert({
      where: { name: role.name },
      update: { priority: role.priority, homePath: role.homePath },
      create: role,
    });
    roleIds.set(role.name, id);
  }

  const areaIds = new Map<string, string>();
  for (const name of AREAS) {
    const { id } = await prisma.area.upsert({
      where: { name },
      update: {},
      create: { name },
    });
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
  console.log(`Test users' password: ${PASSWORD}`);
}

try {
  await main();
} finally {
  await prisma.$disconnect();
}

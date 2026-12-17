import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { MailSender } from '../src/mail/mail-sender.js';
import { MemoryMailSender } from '../src/mail/memory-mail-sender.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { Member } from '../src/team/member.js';
import type { UserStatus } from '../src/generated/prisma/client.js';
import { acceptCurrentTerms } from './terms.js';

// Needs the database running (`npm run db:up`), migrated, and a valid .env.
// Uses its own users (e2e-list-*@edin.test). Other e2e files add members to
// the same database, so the order is checked over the whole list and on
// relative positions, never on exact indexes.
const PASSWORD = 'Test-password-1';
const DIRECTOR = 'e2e-list-director@edin.test';
const COORDINATOR = 'e2e-list-coordinator@edin.test';
const THERAPIST = 'e2e-list-therapist@edin.test';

const collator = new Intl.Collator('es', { sensitivity: 'base' });
const isInvitation = (m: Member) =>
  m.status === 'INVITATION_PENDING' || m.status === 'INVITATION_EXPIRED';

describe('Team · list members (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const cookies = new Map<string, string>();

  async function prepareUser(
    email: string,
    roleName: string,
    person: { firstName: string; lastName: string; preferredName?: string },
    status: UserStatus = 'ACTIVE',
  ) {
    const role = await prisma.role.findUniqueOrThrow({
      where: { name: roleName },
    });
    const hash = await argon2.hash(PASSWORD);
    const user = await prisma.user.upsert({
      where: { email },
      update: { status, passwordHash: hash, failedAttempts: 0 },
      create: {
        email,
        status,
        passwordHash: hash,
        person: { create: person },
      },
    });
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId: role.id } },
      update: {},
      create: { userId: user.id, roleId: role.id },
    });
    await acceptCurrentTerms(prisma, user.id);
    return user;
  }

  async function login(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const set = res.headers['set-cookie'] as unknown as string[];
    return set.find((c) => c.startsWith('edin_session='))!.split(';')[0]!;
  }

  const get = (path: string, email: string) =>
    request(app.getHttpServer()).get(path).set('Cookie', cookies.get(email)!);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailSender)
      .useValue(new MemoryMailSender())
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    await prepareUser(DIRECTOR, 'Dirección', {
      firstName: 'Dana',
      lastName: 'E2e Lista Directora',
    });
    await prepareUser(COORDINATOR, 'Coordinación', {
      firstName: 'Julián',
      lastName: 'E2e Lista Coordinador',
    });
    await prepareUser(THERAPIST, 'Terapeuta', {
      firstName: 'María Inés',
      preferredName: 'Mai',
      lastName: 'E2e Lista Terapeuta',
    });
    // A disabled member, also listed (the front end shows them with "Ver inactivos").
    await prepareUser(
      'e2e-list-disabled@edin.test',
      'Terapeuta',
      { firstName: 'Laura', lastName: 'E2e Lista Anterior' },
      'DISABLED',
    );
    // An invitation whose last name would come first alphabetically.
    const invited = await prisma.user.upsert({
      where: { email: 'e2e-list-invited@edin.test' },
      update: {},
      create: {
        email: 'e2e-list-invited@edin.test',
        status: 'INVITATION_PENDING',
        person: { create: { firstName: 'Abel', lastName: 'Aaa E2e Invitado' } },
      },
    });
    const director = await prisma.user.findUniqueOrThrow({
      where: { email: DIRECTOR },
    });
    await prisma.invitation.upsert({
      where: { tokenHash: 'e2e-list-invited-token-hash' },
      update: {},
      create: {
        userId: invited.id,
        tokenHash: 'e2e-list-invited-token-hash',
        invitedById: director.personId,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });

    for (const email of [DIRECTOR, COORDINATOR, THERAPIST]) {
      cookies.set(email, await login(email));
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('Dirección and Coordinación see the team (criterion 16)', async () => {
    await get('/team/members', DIRECTOR).expect(200);
    await get('/team/members', COORDINATOR).expect(200);
  });

  it('a therapist gets 403', async () => {
    const res = await get('/team/members', THERAPIST).expect(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('"Función" lists every active role but Terapeuta (criterion 6)', async () => {
    const { body } = await get('/team/functions', COORDINATOR).expect(200);
    const functions = body as string[];
    expect(functions).toEqual(
      expect.arrayContaining([
        'Dirección',
        'Coordinación',
        'Admisión',
        'Secretaría',
      ]),
    );
    // Therapists are found by "Área".
    expect(functions).not.toContain('Terapeuta');
    // Same order as "Roles y permisos": by priority.
    expect(functions.indexOf('Dirección')).toBeLessThan(
      functions.indexOf('Coordinación'),
    );
    await get('/team/functions', THERAPIST).expect(403);
  });

  it('Coordinación sees the team but cannot invite (criterion 16)', async () => {
    const coordinator = await prisma.user.findUniqueOrThrow({
      where: { email: COORDINATOR },
    });
    const server = app.getHttpServer();
    const cookie = cookies.get(COORDINATOR)!;
    // Guards run before validation, so an empty body is enough to hit them.
    for (const res of [
      await get('/team/options', COORDINATOR),
      await request(server)
        .post('/team/invitations')
        .set('Cookie', cookie)
        .send({}),
      await request(server)
        .post(`/team/members/${coordinator.id}/invitation`)
        .set('Cookie', cookie)
        .send({}),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
    }
  });

  it('invitations come last, after everyone else (criterion 13)', async () => {
    const { body } = await get('/team/members', COORDINATOR).expect(200);
    const members = body as Member[];
    const firstInvitation = members.findIndex(isInvitation);
    expect(firstInvitation).toBeGreaterThan(-1);
    // Everything after the first invitation is an invitation: they don't mix
    // with the members, so the front end can count members apart.
    expect(members.slice(firstInvitation).every(isInvitation)).toBe(true);
    const emails = members.map((m) => m.email);
    expect(emails.indexOf('e2e-list-invited@edin.test')).toBeGreaterThan(
      emails.indexOf(THERAPIST),
    );
  });

  it('whoever has pending items first, then the rest; each group by last name', async () => {
    const { body } = await get('/team/members', DIRECTOR).expect(200);
    const members = (body as Member[]).filter((m) => !isInvitation(m));
    const group = (m: Member) => (m.pending.length > 0 ? 0 : 1);
    for (let i = 1; i < members.length; i++) {
      const previous = members[i - 1]!;
      const current = members[i]!;
      expect(group(previous)).toBeLessThanOrEqual(group(current));
      if (group(previous) === group(current)) {
        expect(
          collator.compare(previous.lastName, current.lastName),
        ).toBeLessThanOrEqual(0);
      }
    }
    const lastNames = members.map((m) => m.lastName);
    // Disabled: no pending items, so after the active ones that have some.
    expect(lastNames.indexOf('E2e Lista Coordinador')).toBeLessThan(
      lastNames.indexOf('E2e Lista Anterior'),
    );
  });

  it('each card brings what the screen needs', async () => {
    const { body } = await get('/team/members', DIRECTOR).expect(200);
    const members = body as Member[];
    expect(members.find((m) => m.email === THERAPIST)).toMatchObject({
      firstName: 'Mai',
      registeredFirstName: 'María Inés',
      status: 'ACTIVE',
      roles: ['Terapeuta'],
      patientCount: null,
      // Documents can't be loaded yet: all 5 of Terapeuta are missing.
      pending: [{ kind: 'FILE_MISSING', count: 5 }],
    });
    expect(members.find((m) => m.email === COORDINATOR)).toMatchObject({
      roles: ['Coordinación'],
      patientCount: null,
    });
    expect(
      members.find((m) => m.email === 'e2e-list-disabled@edin.test'),
    ).toMatchObject({ status: 'DISABLED' });
  });

  it('GET /areas gives the active areas to whoever sees the team', async () => {
    await prisma.area.upsert({
      where: { name: 'Psicología' },
      update: { active: true },
      create: { name: 'Psicología', nameKey: 'psicologia' },
    });
    const { body } = await get('/areas', COORDINATOR).expect(200);
    expect(body).toEqual(
      expect.arrayContaining([
        { id: expect.any(String) as string, name: 'Psicología' },
      ]),
    );
    await get('/areas', THERAPIST).expect(403);
  });

  it('without a session, 401', async () => {
    await request(app.getHttpServer()).get('/team/members').expect(401);
    await request(app.getHttpServer()).get('/areas').expect(401);
  });
});

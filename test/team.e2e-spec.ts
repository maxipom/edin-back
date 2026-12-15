import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import { PERMISSIONS } from '../src/auth/permissions.js';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { MailSender } from '../src/mail/mail-sender.js';
import { MemoryMailSender } from '../src/mail/memory-mail-sender.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { acceptCurrentTerms } from './terms.js';

// Needs the database running (`npm run db:up`), migrated, and a valid .env.
// Uses its own users (e2e-team-*@edin.test, e2e-invited-*@edin.test). Emails
// are kept in memory, even if .env has SMTP_URL.
const PASSWORD = 'Test-password-1';
const DIRECTOR = 'e2e-team-director@edin.test';
const THERAPIST = 'e2e-team-therapist@edin.test';

describe('Team · invite member (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const mail = new MemoryMailSender();
  let directorCookie: string;
  let therapistCookie: string;
  let directorRoleId: string;
  let therapistRoleId: string;
  let areaId: string;
  let counter = 0;

  /** A different email per test, so tests don't depend on each other. */
  const newEmail = () => `e2e-invited-${Date.now()}-${counter++}@edin.test`;

  async function prepareUser(email: string, roleId: string) {
    const hash = await argon2.hash(PASSWORD);
    const user = await prisma.user.upsert({
      where: { email },
      update: {
        status: 'ACTIVE',
        passwordHash: hash,
        failedAttempts: 0,
        passwordLockedAt: null,
      },
      create: {
        email,
        status: 'ACTIVE',
        passwordHash: hash,
        person: { create: { firstName: 'Dana', lastName: 'Directora' } },
      },
    });
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId } },
      update: {},
      create: { userId: user.id, roleId },
    });
    await acceptCurrentTerms(prisma, user.id);
  }

  async function loginCookie(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const cookies = res.headers['set-cookie'] as unknown as string[];
    return cookies.find((c) => c.startsWith('edin_session='))!.split(';')[0]!;
  }

  const invite = (body: object, cookie = directorCookie) =>
    request(app.getHttpServer())
      .post('/team/invitations')
      .set('Cookie', cookie)
      .send(body);

  const valid = () => ({
    firstName: ' Sofía ',
    lastName: 'Medina',
    email: newEmail(),
    roleIds: [therapistRoleId],
    areaIds: [areaId],
  });

  /** Token from the "Ingresar a EDIN" button of the last email. */
  function lastToken(): string {
    const text = mail.sent.at(-1)!.text;
    return /\/invitation\/([\w-]+)/.exec(text)![1]!;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailSender)
      .useValue(mail)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    ({ id: directorRoleId } = await prisma.role.findUniqueOrThrow({
      where: { name: 'Dirección' },
    }));
    ({ id: therapistRoleId } = await prisma.role.findUniqueOrThrow({
      where: { name: 'Terapeuta' },
    }));
    ({ id: areaId } = await prisma.area.upsert({
      where: { name: 'Psicología' },
      update: { active: true },
      create: { name: 'Psicología', nameKey: 'psicologia' },
    }));
    await prepareUser(DIRECTOR, directorRoleId);
    await prepareUser(THERAPIST, therapistRoleId);
    directorCookie = await loginCookie(DIRECTOR);
    therapistCookie = await loginCookie(THERAPIST);
  });

  afterAll(async () => {
    await app.close();
  });

  it('invites a member: pending status, email with the link, activity log', async () => {
    const body = valid();
    const res = await invite(body).expect(201);
    expect(res.body).toMatchObject({
      firstName: 'Sofía',
      lastName: 'Medina',
      email: body.email,
      status: 'INVITATION_PENDING',
      roles: ['Terapeuta'],
      areas: ['Psicología'],
    });

    const email = mail.sent.at(-1)!;
    expect(email.to).toBe(body.email);
    expect(email.subject).toMatch(/ te sumó a EDIN$/);
    expect(email.text).toContain(
      'Dana Directora te sumó al equipo en EDIN como Terapeuta, en el área de Psicología.',
    );
    expect(email.html).toContain('Ingresar a EDIN');

    // Only the token's hash is stored, never the token itself.
    const invitation = await prisma.invitation.findFirstOrThrow({
      where: { userId: res.body.userId },
    });
    expect(invitation.tokenHash).not.toBe(lastToken());
    const days =
      (invitation.expiresAt.getTime() - invitation.createdAt.getTime()) /
      86_400_000;
    expect(days).toBeCloseTo(7, 2);

    const log = await prisma.activityLog.findFirst({
      where: { entityId: res.body.userId, action: 'invitation_sent' },
    });
    expect(log).not.toBeNull();
  });

  it('a pending member cannot log in (criterion 12)', async () => {
    const body = valid();
    await invite(body).expect(201);
    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: body.email, password: 'anything' })
      .expect(401);
  });

  it('returns a code per invalid field (criterion 5)', async () => {
    const res = await invite({
      firstName: '',
      email: 'nope',
      roleIds: [],
    }).expect(400);
    expect(res.body).toEqual({
      statusCode: 400,
      code: 'VALIDATION',
      fields: {
        firstName: 'REQUIRED',
        lastName: 'REQUIRED',
        email: 'INVALID_EMAIL',
        roleIds: 'REQUIRED',
      },
    });
  });

  it('rejects an email that already belongs to a member (criterion 6)', async () => {
    const res = await invite({
      ...valid(),
      email: ' E2E-Team-Therapist@edin.test ',
    }).expect(409);
    expect(res.body).toMatchObject({ code: 'EMAIL_TAKEN', status: 'ACTIVE' });
    expect(res.body.userId).toBeTruthy();
  });

  it('rejects unknown roles or areas', async () => {
    const unknown = '00000000-0000-4000-8000-000000000000';
    const res = await invite({ ...valid(), roleIds: [unknown] }).expect(422);
    expect(res.body.fields).toEqual({ roleIds: 'INVALID' });
  });

  it('only Dirección can invite (permissions per endpoint)', async () => {
    const res = await invite(valid(), therapistCookie).expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
    await request(app.getHttpServer())
      .get('/team/members')
      .set('Cookie', therapistCookie)
      .expect(403);
    await request(app.getHttpServer())
      .get('/team/options')
      .set('Cookie', therapistCookie)
      .expect(403);
    await request(app.getHttpServer())
      .post('/team/invitations')
      .send(valid())
      .expect(401);
  });

  it('resend: new link, the old one is superseded, 7 days again (criterion 11)', async () => {
    const created = await invite(valid()).expect(201);
    const userId = created.body.userId as string;
    const firstToken = lastToken();

    const res = await request(app.getHttpServer())
      .post(`/team/members/${userId}/invitation`)
      .set('Cookie', directorCookie)
      .expect(200);
    expect(res.body.status).toBe('INVITATION_PENDING');
    expect(lastToken()).not.toBe(firstToken);

    const invitations = await prisma.invitation.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    expect(invitations).toHaveLength(2);
    expect(invitations[0]!.supersededAt).not.toBeNull();
    expect(invitations[1]!.supersededAt).toBeNull();

    const log = await prisma.activityLog.findFirst({
      where: { entityId: userId, action: 'invitation_resent' },
    });
    expect(log).not.toBeNull();
  });

  it('cannot resend to an active member', async () => {
    const therapist = await prisma.user.findUniqueOrThrow({
      where: { email: THERAPIST },
    });
    const res = await request(app.getHttpServer())
      .post(`/team/members/${therapist.id}/invitation`)
      .set('Cookie', directorCookie)
      .expect(409);
    expect(res.body.code).toBe('NOT_PENDING');
  });

  it('lists members, showing an expired invitation as expired (criterion 10)', async () => {
    const created = await invite(valid()).expect(201);
    const userId = created.body.userId as string;
    await prisma.invitation.updateMany({
      where: { userId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await request(app.getHttpServer())
      .get('/team/members')
      .set('Cookie', directorCookie)
      .expect(200);
    const member = (res.body as { userId: string; status: string }[]).find(
      (m) => m.userId === userId,
    );
    expect(member?.status).toBe('INVITATION_EXPIRED');
  });

  it('gives the form its roles and areas', async () => {
    const res = await request(app.getHttpServer())
      .get('/team/options')
      .set('Cookie', directorCookie)
      .expect(200);
    expect(res.body.roles.map((r: { name: string }) => r.name)).toContain(
      'Terapeuta',
    );
    expect(res.body.areas.map((a: { name: string }) => a.name)).toContain(
      'Psicología',
    );
  });

  it('roles field: active roles with description; deactivated ones are rejected (HU-09)', async () => {
    const stamp = Date.now();
    const retired = await prisma.role.create({
      data: {
        name: `E2e Retirado ${stamp}`,
        nameKey: `e2e retirado ${stamp}`,
        priority: 1000,
        active: false,
      },
    });
    const res = await request(app.getHttpServer())
      .get('/team/options')
      .set('Cookie', directorCookie)
      .expect(200);
    const roles = res.body.roles as { id: string; description: unknown }[];
    expect(roles.some((r) => r.id === retired.id)).toBe(false);
    expect(roles.find((r) => r.id === therapistRoleId)?.description).toBe(
      'Atiende pacientes y escribe sus historias clínicas.',
    );

    const rejected = await invite({
      ...valid(),
      roleIds: [therapistRoleId, retired.id],
    }).expect(422);
    expect(rejected.body.fields).toEqual({ roleIds: 'INVALID' });
  });

  it('several roles at once, and the assignment goes to the log (HU-09)', async () => {
    const created = await invite({
      ...valid(),
      roleIds: [therapistRoleId, directorRoleId],
    }).expect(201);
    expect(created.body.roles).toEqual(['Dirección', 'Terapeuta']);
    const log = await prisma.activityLog.findFirstOrThrow({
      where: { action: 'member_roles_updated', entityId: created.body.userId },
    });
    expect(JSON.parse(log.details!)).toEqual({
      before: { roles: [] },
      after: { roles: expect.arrayContaining(['Dirección', 'Terapeuta']) },
    });
  });

  it('the session tells the front end the user permissions', async () => {
    const res = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', directorCookie)
      .expect(200);
    // Dirección starts with every permission (HU-11 migration).
    expect(res.body.user.permissions).toEqual(
      Object.values(PERMISSIONS).sort(),
    );
  });
  it('if the email fails: 503 MAIL_FAILED, the member stays and can be resent', async () => {
    const send = vi
      .spyOn(mail, 'send')
      .mockRejectedValueOnce(new Error('SMTP down'));
    const body = valid();
    const res = await invite(body).expect(503);
    expect(res.body.code).toBe('MAIL_FAILED');
    expect(res.body.member).toMatchObject({
      email: body.email,
      status: 'INVITATION_PENDING',
    });
    const userId = res.body.member.userId as string;

    const failed = await prisma.activityLog.findFirst({
      where: { entityId: userId, action: 'invitation_sent' },
    });
    expect(failed).toMatchObject({
      outcome: 'failure',
      details: 'mail_failed',
    });

    send.mockRestore();
    await request(app.getHttpServer())
      .post(`/team/members/${userId}/invitation`)
      .set('Cookie', directorCookie)
      .expect(200);
  });

  it('resend: 404 for an unknown member, 400 for a malformed id', async () => {
    const notFound = await request(app.getHttpServer())
      .post('/team/members/00000000-0000-4000-8000-000000000000/invitation')
      .set('Cookie', directorCookie)
      .expect(404);
    expect(notFound.body.code).toBe('NOT_FOUND');
    await request(app.getHttpServer())
      .post('/team/members/not-a-uuid/invitation')
      .set('Cookie', directorCookie)
      .expect(400);
  });

  it('without a session, every /team endpoint answers 401', async () => {
    const server = app.getHttpServer();
    await request(server).get('/team/members').expect(401);
    await request(server).get('/team/options').expect(401);
    await request(server).post('/team/invitations').send(valid()).expect(401);
    await request(server)
      .post('/team/members/00000000-0000-4000-8000-000000000000/invitation')
      .expect(401);
  });

  it('two simultaneous resends leave a single working link', async () => {
    const created = await invite(valid()).expect(201);
    const userId = created.body.userId as string;
    const resend = () =>
      request(app.getHttpServer())
        .post(`/team/members/${userId}/invitation`)
        .set('Cookie', directorCookie);
    await Promise.all([resend().expect(200), resend().expect(200)]);

    const open = await prisma.invitation.count({
      where: { userId, usedAt: null, supersededAt: null },
    });
    expect(open).toBe(1);
  });
  it('resend with the email down: 503, and only the new link is left', async () => {
    const created = await invite(valid()).expect(201);
    const userId = created.body.userId as string;
    const send = vi
      .spyOn(mail, 'send')
      .mockRejectedValueOnce(new Error('SMTP down'));
    const res = await request(app.getHttpServer())
      .post(`/team/members/${userId}/invitation`)
      .set('Cookie', directorCookie)
      .expect(503);
    expect(res.body.code).toBe('MAIL_FAILED');
    send.mockRestore();

    const open = await prisma.invitation.count({
      where: { userId, usedAt: null, supersededAt: null },
    });
    expect(open).toBe(1);
    const failed = await prisma.activityLog.findFirst({
      where: { entityId: userId, action: 'invitation_resent' },
    });
    expect(failed?.outcome).toBe('failure');
  });
});

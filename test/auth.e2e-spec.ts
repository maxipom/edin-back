import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import * as argon2 from 'argon2';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { UserStatus } from '../src/generated/prisma/client.js';

// Needs the database running (`npm run db:up`), migrated, and a valid .env.
// Uses its own users (e2e-*@edin.test), which are reset before each test.
const PASSWORD = 'Test-password-1';
const ACTIVE_EMAIL = 'e2e-active@edin.test';
const DISABLED_EMAIL = 'e2e-disabled@edin.test';

describe('Authentication (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let hash: string;

  async function prepareUser(email: string, status: UserStatus) {
    const role = await prisma.role.upsert({
      where: { name: 'Terapeuta' },
      update: {},
      create: { name: 'Terapeuta', priority: 3, homePath: '/my-patients' },
    });
    const data = {
      status,
      passwordHash: hash,
      failedAttempts: 0,
      passwordLockedAt: null,
    };
    const user = await prisma.user.upsert({
      where: { email },
      update: data,
      create: {
        email,
        ...data,
        person: { create: { firstName: 'E2E', lastName: 'Test' } },
      },
    });
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId: role.id } },
      update: {},
      create: { userId: user.id, roleId: role.id },
    });
    return user;
  }

  const login = (email: string, password: string) =>
    request(app.getHttpServer()).post('/auth/login').send({ email, password });

  function cookieOf(res: request.Response): string {
    const setCookie = res.headers['set-cookie'] as unknown as string[];
    const cookie = setCookie.find((c) => c.startsWith('edin_session='));
    if (!cookie) throw new Error('No session cookie in the response');
    return cookie.split(';')[0]!;
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    hash = await argon2.hash(PASSWORD);
  });

  beforeEach(async () => {
    await prepareUser(ACTIVE_EMAIL, 'ACTIVE');
    await prepareUser(DISABLED_EMAIL, 'DISABLED');
  });

  afterAll(async () => {
    await app.close();
  });

  it('logs in, reads the session and logs out', async () => {
    const res = await login(' E2E-Active@edin.test ', PASSWORD).expect(200);
    expect(res.body).toMatchObject({
      user: {
        email: ACTIVE_EMAIL,
        roles: ['Terapeuta'],
        homePath: '/my-patients',
      },
      idleMinutes: 30,
    });
    const setCookie = (res.headers['set-cookie'] as unknown as string[])[0]!;
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);

    const cookie = cookieOf(res);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookie)
      .expect(200);

    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Cookie', cookie)
      .expect(204);

    // The same cookie no longer works: the session was ended in the database.
    const after = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookie)
      .expect(401);
    expect(after.body.code).toBe('UNAUTHENTICATED');
  });

  it('denies access without a cookie, but /health stays public', async () => {
    const res = await request(app.getHttpServer()).get('/auth/me').expect(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
    await request(app.getHttpServer()).get('/health').expect(200);
  });

  it('answers the same for a wrong password and an unknown email', async () => {
    const wrong = await login(ACTIVE_EMAIL, 'other').expect(401);
    const unknown = await login('nobody@edin.test', 'other').expect(401);
    expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
    expect(unknown.body).toEqual(wrong.body);
  });

  it('answers the generic error when email or password is missing', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: ACTIVE_EMAIL })
      .expect(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('locks password login after 5 consecutive failed attempts', async () => {
    for (let i = 1; i <= 4; i++) {
      const res = await login(ACTIVE_EMAIL, 'other').expect(401);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
    }
    const fifth = await login(ACTIVE_EMAIL, 'other').expect(401);
    expect(fifth.body.code).toBe('PASSWORD_LOCKED');

    // Not even with the correct password.
    const correct = await login(ACTIVE_EMAIL, PASSWORD).expect(401);
    expect(correct.body.code).toBe('PASSWORD_LOCKED');
  });

  it('a successful login resets the failed attempts counter', async () => {
    for (let i = 1; i <= 4; i++) await login(ACTIVE_EMAIL, 'other').expect(401);
    await login(ACTIVE_EMAIL, PASSWORD).expect(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: ACTIVE_EMAIL },
    });
    expect(user.failedAttempts).toBe(0);
  });

  it('reports "disabled" only when the password is correct', async () => {
    const ok = await login(DISABLED_EMAIL, PASSWORD).expect(401);
    expect(ok.body.code).toBe('USER_DISABLED');
    const wrong = await login(DISABLED_EMAIL, 'other').expect(401);
    expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('ends the session after the idle timeout', async () => {
    const res = await login(ACTIVE_EMAIL, PASSWORD).expect(200);
    const cookie = cookieOf(res);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: ACTIVE_EMAIL },
    });
    // Pretend the last activity was 31 minutes ago.
    await prisma.session.updateMany({
      where: { userId: user.id, endedAt: null },
      data: { lastActivityAt: new Date(Date.now() - 31 * 60_000) },
    });

    const expired = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookie)
      .expect(401);
    expect(expired.body.code).toBe('SESSION_EXPIRED');

    const sessions = await prisma.session.findMany({
      where: { userId: user.id, endReason: 'IDLE_TIMEOUT' },
    });
    expect(sessions.length).toBeGreaterThan(0);
  });

  it('records logins, logouts and failed attempts in the activity log', async () => {
    const since = new Date();
    await login(ACTIVE_EMAIL, 'other').expect(401);
    const res = await login(ACTIVE_EMAIL, PASSWORD).expect(200);
    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Cookie', cookieOf(res))
      .expect(204);

    const user = await prisma.user.findUniqueOrThrow({
      where: { email: ACTIVE_EMAIL },
    });
    const events = await prisma.activityLog.findMany({
      where: { actorId: user.personId, occurredAt: { gte: since } },
      orderBy: { occurredAt: 'asc' },
    });
    expect(events.map((e) => e.action)).toEqual([
      'login_failed',
      'login',
      'logout',
    ]);
  });
});

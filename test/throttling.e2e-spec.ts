import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { configureApp } from '../src/app.setup.js';
import { MailSender } from '../src/mail/mail-sender.js';
import { MemoryMailSender } from '../src/mail/memory-mail-sender.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { acceptCurrentTerms } from './terms.js';

// Rate limits (src/throttling). The rest of the suite runs with them off
// (vitest.config.e2e.ts); this file turns them on for its own app.
// Uses its own users (e2e-throttle-*@edin.test).
const PASSWORD = 'Test-password-1';
const DIRECTOR = 'e2e-throttle-director@edin.test';
const THERAPIST = 'e2e-throttle-therapist@edin.test';

describe('Rate limits (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let directorCookie: string;
  let therapistCookie: string;

  const login = (email: string, password: string) =>
    request(app.getHttpServer()).post('/auth/login').send({ email, password });

  async function prepareUser(email: string, role: string) {
    const { id: roleId } = await prisma.role.findUniqueOrThrow({
      where: { name: role },
    });
    const hash = await argon2.hash(PASSWORD);
    const user = await prisma.user.upsert({
      where: { email },
      update: { status: 'ACTIVE', passwordHash: hash, failedAttempts: 0 },
      create: {
        email,
        status: 'ACTIVE',
        passwordHash: hash,
        person: { create: { firstName: 'Tobi', lastName: 'Límite' } },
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
    const res = await login(email, PASSWORD).expect(200);
    const cookies = res.headers['set-cookie'] as unknown as string[];
    return cookies.find((c) => c.startsWith('edin_session='))!.split(';')[0]!;
  }

  beforeAll(async () => {
    // ConfigModule reads the environment when app.module.js is first
    // imported, so set the variable first and import it afterwards.
    vi.stubEnv('RATE_LIMIT_ENABLED', 'true');
    // So the tests can come from several IPs (X-Forwarded-For).
    vi.stubEnv('TRUST_PROXY', '1');
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailSender)
      .useValue(new MemoryMailSender())
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    for (const [name, priority, homePath] of [
      ['Dirección', 1, '/dashboard'],
      ['Terapeuta', 3, '/my-patients'],
    ] as const) {
      await prisma.role.upsert({
        where: { name },
        update: {},
        create: { name, priority, homePath },
      });
    }
    await prepareUser(DIRECTOR, 'Dirección');
    await prepareUser(THERAPIST, 'Terapeuta');
    directorCookie = await loginCookie(DIRECTOR);
    therapistCookie = await loginCookie(THERAPIST);
  });

  afterAll(async () => {
    await app.close();
  });

  it('allows 10 logins per minute per IP and email, then answers 429 RATE_LIMITED', async () => {
    // Unknown emails lock no account.
    const email = 'e2e-throttle-nobody@edin.test';
    for (let i = 0; i < 10; i++) await login(email, 'x').expect(401);
    const res = await login(email, 'x').expect(429);
    expect(res.body).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);

    // Someone else from the same IP (the center's office) can still sign in.
    await login('e2e-throttle-other@edin.test', 'x').expect(401);
    await login(` ${email.toUpperCase()} `, 'x').expect(429);
  });

  it('keeps only part of an unknown email in the activity log', async () => {
    const entry = await prisma.activityLog.findFirstOrThrow({
      where: {
        action: 'login_failed',
        details: { contains: 'e2***@edin.test' },
      },
      orderBy: { occurredAt: 'desc' },
    });
    expect(entry.details).toBe('unknown email: e2***@edin.test');
  });

  it('allows 20 invitations per hour per person, counted apart for each one', async () => {
    const invite = (cookie: string) =>
      request(app.getHttpServer())
        .post('/team/invitations')
        .set('Cookie', cookie)
        .send({}); // Invalid on purpose: the limit counts before validation.

    for (let i = 0; i < 20; i++) await invite(directorCookie).expect(400);
    const res = await invite(directorCookie).expect(429);
    expect(res.body.code).toBe('RATE_LIMITED');

    // Another person has their own counter (and here, no permission).
    await invite(therapistCookie).expect(403);
  });

  it('allows 20 first login requests per minute per IP, whatever the link', async () => {
    const http = () => request(app.getHttpServer());
    // Made-up links (well-formed, unknown): 410, and they all add up.
    const link = (i: number) =>
      `${String(i).padStart(2, '0')}${'a'.repeat(41)}`;
    for (let i = 0; i < 10; i++) {
      await http()
        .get(`/invitations/${link(i)}`)
        .expect(410);
      await http()
        .post(`/invitations/${link(i)}/password`)
        .send({ password: 'Nueva-clave-9' })
        .expect(410);
    }
    const res = await http()
      .get(`/invitations/${link(99)}`)
      .expect(429);
    expect(res.body.code).toBe('RATE_LIMITED');
  });

  it('allows 5 password reset requests per hour per IP and address', async () => {
    const ask = (email: string, ip = '10.0.0.1') =>
      request(app.getHttpServer())
        .post('/password-reset')
        .set('X-Forwarded-For', ip)
        .send({ email });
    const email = 'e2e-throttle-reset-nobody@edin.test';
    for (let i = 0; i < 5; i++) await ask(email).expect(202);
    const res = await ask(` ${email.toUpperCase()} `).expect(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    // Another address, or the same one from another connection, has its
    // own counter: someone else can't use up the person's quota.
    await ask('e2e-throttle-reset-other@edin.test').expect(202);
    await ask(email, '10.0.0.2').expect(202);
    // A request without an email is counted by IP, not in a shared bucket
    // that would block everybody.
    await request(app.getHttpServer())
      .post('/password-reset')
      .set('X-Forwarded-For', '10.0.0.3')
      .send({})
      .expect(400);
  });

  it('counts the signing modal request with the same address', async () => {
    const ask = () =>
      request(app.getHttpServer())
        .post('/password-reset')
        .set('X-Forwarded-For', '10.0.0.4')
        .send({ email: THERAPIST });
    const fromModal = () =>
      request(app.getHttpServer())
        .post('/password-reset/me')
        .set('X-Forwarded-For', '10.0.0.4')
        .set('Cookie', therapistCookie);
    for (let i = 0; i < 4; i++) await ask().expect(202);
    await fromModal().expect(202);
    await ask().expect(429);
    await fromModal().expect(429);
  });

  it('limits any endpoint to 100 requests per minute per IP', async () => {
    for (let i = 0; i < 100; i++) {
      await request(app.getHttpServer()).get('/health').expect(200);
    }
    await request(app.getHttpServer()).get('/health').expect(429);
  });
});

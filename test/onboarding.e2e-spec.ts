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
import { TermsService } from '../src/terms/terms.service.js';
import { acceptCurrentTerms, currentTerms } from './terms.js';

// HU-03 · Completar primer ingreso. Needs the database (see team.e2e-spec.ts).
// Uses its own users (e2e-onboarding-*@edin.test).
const PASSWORD = 'Test-password-1';
const NEW_PASSWORD = 'Nueva-clave-9';
const DIRECTOR = 'e2e-onboarding-director@edin.test';

describe('First login (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const mail = new MemoryMailSender();
  let directorCookie: string;
  let therapistRoleId: string;
  let termsVersion: string;
  let counter = 0;

  const http = () => request(app.getHttpServer());

  /** Invites someone new and returns their email and link token. */
  async function invite(): Promise<{
    email: string;
    token: string;
    userId: string;
  }> {
    const email = `e2e-onboarding-${Date.now()}-${counter++}@edin.test`;
    const res = await http()
      .post('/team/invitations')
      .set('Cookie', directorCookie)
      .send({
        firstName: 'Sofía',
        lastName: 'Medina',
        email,
        roleIds: [therapistRoleId],
      })
      .expect(201);
    return { email, token: lastToken(), userId: res.body.userId };
  }

  function lastToken(): string {
    return /\/invitation\/([\w-]+)/.exec(mail.sent.at(-1)!.text)![1]!;
  }

  const view = (token: string) => http().get(`/invitations/${token}`);
  const acceptTerms = (token: string, version = termsVersion) =>
    http()
      .post(`/invitations/${token}/terms`)
      .set('User-Agent', 'e2e-browser')
      .send({ version });
  const createPassword = (token: string, password = NEW_PASSWORD) =>
    http().post(`/invitations/${token}/password`).send({ password });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailSender)
      .useValue(mail)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const director = await prisma.role.upsert({
      where: { name: 'Dirección' },
      update: {},
      create: { name: 'Dirección', priority: 1, homePath: '/dashboard' },
    });
    ({ id: therapistRoleId } = await prisma.role.upsert({
      where: { name: 'Terapeuta' },
      update: {},
      create: { name: 'Terapeuta', priority: 3, homePath: '/my-patients' },
    }));
    const user = await prisma.user.upsert({
      where: { email: DIRECTOR },
      update: { status: 'ACTIVE', passwordHash: await argon2.hash(PASSWORD) },
      create: {
        email: DIRECTOR,
        status: 'ACTIVE',
        passwordHash: await argon2.hash(PASSWORD),
        person: { create: { firstName: 'Dana', lastName: 'Directora' } },
      },
    });
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId: director.id } },
      update: {},
      create: { userId: user.id, roleId: director.id },
    });
    await acceptCurrentTerms(prisma, user.id);
    const login = await http()
      .post('/auth/login')
      .send({ email: DIRECTOR, password: PASSWORD })
      .expect(200);
    directorCookie = cookieOf(login);
    ({ version: termsVersion } = await currentTerms(prisma));
  });

  afterAll(async () => {
    await app.close();
  });

  it('shows the welcome data and starts at the terms (criteria 1 and 4)', async () => {
    const { email, token } = await invite();
    const res = await view(token).expect(200);
    expect(res.body).toMatchObject({
      firstName: 'Sofía',
      email,
      roles: ['Terapeuta'],
      step: 'terms',
      terms: { version: termsVersion },
    });
    expect(res.body.terms.text).toContain('Ley 25.506');
  });

  it('records the acceptance with version, date, IP and device (criterion 5)', async () => {
    const { token, userId } = await invite();
    await acceptTerms(token).expect(200, { step: 'password' });

    const acceptance = await prisma.termsAcceptance.findFirstOrThrow({
      where: { userId },
      include: { termsVersion: true },
    });
    expect(acceptance.termsVersion.version).toBe(termsVersion);
    expect(acceptance.userAgent).toBe('e2e-browser');
    expect(acceptance.ip).toBeTruthy();
    expect(acceptance.acceptedAt).toBeInstanceOf(Date);
    const log = await prisma.activityLog.findFirst({
      where: { action: 'terms_accepted', actor: { user: { id: userId } } },
    });
    expect(log?.details).toBe(`version ${termsVersion}`);

    // Coming back with the same link resumes at the password (criterion 11).
    const again = await view(token).expect(200);
    expect(again.body.step).toBe('password');
  });

  it('does not accept a terms version other than the one in force', async () => {
    const { token } = await invite();
    const res = await acceptTerms(token, 'old-version').expect(409);
    expect(res.body.code).toBe('TERMS_OUTDATED');
  });

  it('asks for the terms before the password', async () => {
    const { token } = await invite();
    const res = await createPassword(token).expect(409);
    expect(res.body.code).toBe('TERMS_STEP_MISSING');
  });

  it('checks the password rules (criterion 9)', async () => {
    const { token } = await invite();
    await acceptTerms(token).expect(200);
    for (const [password, code] of [
      ['Corta1', 'TOO_SHORT'],
      ['sin-mayuscula-1', 'NO_UPPERCASE'],
      ['Sin-Numeros', 'NO_NUMBER'],
    ]) {
      const res = await createPassword(token, password).expect(400);
      expect(res.body.fields).toEqual({ password: code });
    }
  });

  it('activates the member, opens the session and uses up the link (criterion 10)', async () => {
    const { email, token, userId } = await invite();
    await acceptTerms(token).expect(200);
    const res = await createPassword(token).expect(200);

    expect(res.body.user).toMatchObject({
      email,
      homePath: '/my-patients',
      pendingTerms: false,
    });
    const cookie = cookieOf(res);
    await http().get('/auth/me').set('Cookie', cookie).expect(200);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.status).toBe('ACTIVE');
    const login = await prisma.activityLog.findFirst({
      where: {
        action: 'login',
        details: 'first login',
        actor: { user: { id: userId } },
      },
    });
    expect(login).not.toBeNull();
    const activated = await prisma.activityLog.findFirst({
      where: { action: 'account_activated', entityId: userId },
    });
    expect(activated?.outcome).toBe('success');

    // The link no longer works, and the new password does.
    const reused = await view(token).expect(410);
    expect(reused.body.code).toBe('INVITATION_INVALID');
    await createPassword(token).expect(410);
    await http()
      .post('/auth/login')
      .send({ email, password: NEW_PASSWORD })
      .expect(200);
  });

  it('answers 410 for unknown, expired and replaced links (criterion 3)', async () => {
    await view('not-a-token').expect(410);
    await view('a'.repeat(43)).expect(410);

    const expired = await invite();
    await prisma.invitation.updateMany({
      where: { userId: expired.userId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await view(expired.token).expect(410);
    await acceptTerms(expired.token).expect(410);

    // A resend replaces the link, but keeps the accepted terms (criterion 11).
    const resent = await invite();
    await acceptTerms(resent.token).expect(200);
    await http()
      .post(`/team/members/${resent.userId}/invitation`)
      .set('Cookie', directorCookie)
      .expect(200);
    await view(resent.token).expect(410);
    const fresh = await view(lastToken()).expect(200);
    expect(fresh.body.step).toBe('password');
  });

  it('with new terms, only the terms work until they are accepted (criterion 12)', async () => {
    const { email, token, userId } = await invite();
    await acceptTerms(token).expect(200);
    await createPassword(token).expect(200);

    // Publish a new version. The other spec files share this database and
    // run at the same time, so it's dated in the future (not in force for
    // them) and only this app treats it as current. Nothing is deleted.
    const next = await prisma.termsVersion.create({
      data: {
        version: `e2e-${Date.now()}`,
        text: 'Nuevos términos de prueba.',
        publishedAt: new Date('2999-01-01'),
      },
    });
    const terms = app.get(TermsService);
    vi.spyOn(terms, 'current').mockResolvedValue({
      id: next.id,
      version: next.version,
      text: next.text,
    });

    const login = await http()
      .post('/auth/login')
      .send({ email, password: NEW_PASSWORD })
      .expect(200);
    expect(login.body.user.pendingTerms).toBe(true);
    const cookie = cookieOf(login);

    const blocked = await http()
      .get('/team/members')
      .set('Cookie', cookie)
      .expect(403);
    expect(blocked.body.code).toBe('TERMS_PENDING');
    const current = await http()
      .get('/terms/current')
      .set('Cookie', cookie)
      .expect(200);
    expect(current.body).toMatchObject({
      version: next.version,
      accepted: false,
    });

    // The old version no longer counts.
    await http()
      .post('/terms/acceptance')
      .set('Cookie', cookie)
      .send({ version: termsVersion })
      .expect(409);
    await http()
      .post('/terms/acceptance')
      .set('Cookie', cookie)
      .send({ version: next.version })
      .expect(204);
    const me = await http().get('/auth/me').set('Cookie', cookie).expect(200);
    expect(me.body.user.pendingTerms).toBe(false);
    // Past the terms: now it's the usual permission check (a therapist
    // can't see the team).
    const after = await http()
      .get('/team/members')
      .set('Cookie', cookie)
      .expect(403);
    expect(after.body.code).not.toBe('TERMS_PENDING');
    expect(await prisma.termsAcceptance.count({ where: { userId } })).toBe(2);
    vi.restoreAllMocks();
  });
});

function cookieOf(res: request.Response): string {
  const cookies = res.headers['set-cookie'] as unknown as string[];
  return cookies.find((c) => c.startsWith('edin_session='))!.split(';')[0]!;
}

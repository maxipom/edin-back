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
import { acceptCurrentTerms } from './terms.js';

// HU-04 · Recuperar contraseña. Needs the database (see team.e2e-spec.ts).
// Uses its own users (e2e-reset-*@edin.test).
const OLD_PASSWORD = 'Vieja-clave-1';
const NEW_PASSWORD = 'Nueva-clave-9';

describe('Password reset (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const mail = new MemoryMailSender();
  let counter = 0;

  const http = () => request(app.getHttpServer());

  /** An active member with OLD_PASSWORD and the terms accepted. */
  async function member(
    status: 'ACTIVE' | 'DISABLED' | 'INVITATION_PENDING' = 'ACTIVE',
  ): Promise<{ email: string; userId: string }> {
    const email = `e2e-reset-${Date.now()}-${counter++}@edin.test`;
    const user = await prisma.user.create({
      data: {
        email,
        status,
        passwordHash:
          status === 'INVITATION_PENDING'
            ? null
            : await argon2.hash(OLD_PASSWORD),
        person: { create: { firstName: 'Sofía', lastName: 'Medina' } },
      },
    });
    await acceptCurrentTerms(prisma, user.id);
    return { email, userId: user.id };
  }

  const ask = (email: string) => http().post('/password-reset').send({ email });
  const view = (token: string) => http().get(`/password-reset/${token}`);
  const save = (token: string, password = NEW_PASSWORD, cookie?: string) => {
    const req = http().post(`/password-reset/${token}`);
    if (cookie) req.set('Cookie', cookie);
    return req.send({ password });
  };
  const login = (email: string, password: string) =>
    http().post('/auth/login').send({ email, password });

  /** The emails sent to an address (sending doesn't block the answer). */
  async function mailsTo(email: string, count = 1) {
    for (let i = 0; i < 50; i++) {
      const found = mail.sent.filter((m) => m.to === email);
      if (found.length >= count) return found;
      await new Promise((r) => setTimeout(r, 20));
    }
    return mail.sent.filter((m) => m.to === email);
  }

  /** The newest log entry matching `where`, waiting for it (logging doesn't block the answer). */
  async function logEntry(where: Record<string, unknown>) {
    for (let i = 0; i < 50; i++) {
      const entry = await prisma.activityLog.findFirst({
        where,
        orderBy: { occurredAt: 'desc' },
      });
      if (entry) return entry;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`No activity log entry for ${JSON.stringify(where)}`);
  }

  /** Asks for a link and returns its token. */
  async function linkFor(email: string): Promise<string> {
    // As if the minute before "Reenviar correo" had passed.
    await prisma.passwordReset.updateMany({
      where: { user: { email } },
      data: { createdAt: new Date(Date.now() - 2 * 60_000) },
    });
    const before = mail.sent.filter((m) => m.to === email).length;
    await ask(email).expect(202);
    const sent = await mailsTo(email, before + 1);
    return tokenIn(sent.at(-1)!.text);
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
  });

  afterAll(async () => {
    await app.close();
  });

  it('asks for a valid email (criterion 2)', async () => {
    const res = await ask('not-an-email').expect(400);
    expect(res.body).toMatchObject({ fields: { email: 'INVALID_EMAIL' } });
  });

  it('emails the link with the story texts (criteria 4 and 6)', async () => {
    const { email } = await member();
    const res = await ask(` ${email.toUpperCase()} `).expect(202);
    expect(res.body).toEqual({});
    const [sent] = await mailsTo(email);
    expect(sent!.subject).toBe('Creá tu contraseña nueva de EDIN');
    expect(sent!.text).toContain('Crear contraseña nueva: http://');
    expect(sent!.text).toContain(
      'El enlace vence en 1 hora y sirve una sola vez. Si no lo pediste, ignorá este correo: tu contraseña no cambia.',
    );
    await view(tokenIn(sent!.text)).expect(200, { email });
  });

  it('answers the same for unknown, pending and disabled accounts, without emailing them (criterion 4)', async () => {
    const pending = await member('INVITATION_PENDING');
    const disabled = await member('DISABLED');
    const unknown = `e2e-reset-nobody-${Date.now()}@edin.test`;
    for (const email of [unknown, pending.email, disabled.email]) {
      const res = await ask(email).expect(202);
      expect(res.body).toEqual({});
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(
      mail.sent.filter((m) =>
        [unknown, pending.email, disabled.email].includes(m.to),
      ),
    ).toEqual([]);
    const entry = await logEntry({
      action: 'password_reset_requested',
      outcome: 'denied',
      entityId: disabled.userId,
    });
    expect(entry.details).toBe(`no email sent: DISABLED`);
  });

  it('keeps only part of an unknown email in the activity log', async () => {
    await ask('e2e-reset-stranger@edin.test').expect(202);
    const entry = await logEntry({
      action: 'password_reset_requested',
      details: 'unknown email: e2***@edin.test',
    });
    expect(entry.outcome).toBe('denied');
  });

  it('each request supersedes the previous link (criteria 5 and 7)', async () => {
    const { email } = await member();
    const first = await linkFor(email);
    const second = await linkFor(email);
    const res = await view(first).expect(410);
    expect(res.body.code).toBe('RESET_LINK_INVALID');
    await view(second).expect(200);
  });

  it('leaves a single working link when two requests arrive together (criterion 5)', async () => {
    const { email, userId } = await member();
    await Promise.all([ask(email).expect(202), ask(email).expect(202)]);
    // Wait until both are logged: by then both were handled.
    for (let i = 0; i < 50; i++) {
      const logged = await prisma.activityLog.count({
        where: { action: 'password_reset_requested', entityId: userId },
      });
      if (logged === 2) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const live = await prisma.passwordReset.count({
      where: { userId, usedAt: null, supersededAt: null },
    });
    expect(live).toBe(1);
    expect(await mailsTo(email)).toHaveLength(1);
  });

  it("doesn't replace a link sent less than a minute ago", async () => {
    const { email, userId } = await member();
    await ask(email).expect(202);
    const [first] = await mailsTo(email);
    await ask(email).expect(202);
    await logEntry({
      action: 'password_reset_requested',
      entityId: userId,
      details: 'no email sent: link sent less than a minute ago',
    });
    expect(mail.sent.filter((m) => m.to === email)).toHaveLength(1);
    await view(tokenIn(first!.text)).expect(200);
  });

  it('logs a failed email without telling the person (mail server down)', async () => {
    const { email, userId } = await member();
    vi.spyOn(mail, 'send').mockRejectedValueOnce(new Error('SMTP down'));
    await ask(email).expect(202);
    const entry = await logEntry({
      action: 'password_reset_requested',
      entityId: userId,
    });
    expect(entry).toMatchObject({ outcome: 'failure', details: 'mail_failed' });
  });

  it('rejects expired, made-up and malformed links (criterion 7)', async () => {
    const { email, userId } = await member();
    const token = await linkFor(email);
    await prisma.passwordReset.updateMany({
      where: { userId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await view(token).expect(410);
    await save(token).expect(410);
    await view('a'.repeat(43)).expect(410);
    await view('short').expect(410);
  });

  it('validates the password rules and rejects the old one (criterion 8)', async () => {
    const { email } = await member();
    const token = await linkFor(email);
    const weak = await save(token, 'short').expect(400);
    expect(weak.body.fields).toEqual({ password: 'TOO_SHORT' });
    const same = await save(token, OLD_PASSWORD).expect(400);
    expect(same.body).toMatchObject({
      code: 'VALIDATION',
      fields: { password: 'SAME_AS_OLD' },
    });
    // The link still works after a rejected password.
    await view(token).expect(200);
  });

  it('changes the password, unlocks the login, closes other sessions and logs it (criterion 9)', async () => {
    const { email, userId } = await member();
    const otherDevice = cookieOf(await login(email, OLD_PASSWORD).expect(200));
    // Paused after 5 wrong attempts (HU-01).
    await prisma.user.update({
      where: { id: userId },
      data: { failedAttempts: 5, passwordLockedAt: new Date() },
    });

    const token = await linkFor(email);
    await save(token).expect(200, { signedIn: false });

    await login(email, OLD_PASSWORD).expect(401);
    await login(email, NEW_PASSWORD).expect(200);
    await http().get('/auth/me').set('Cookie', otherDevice).expect(401);
    const closed = await prisma.session.findFirstOrThrow({
      where: { userId, endReason: 'PASSWORD_CHANGED' },
    });
    expect(closed.endedAt).not.toBeNull();

    const entry = await prisma.activityLog.findFirstOrThrow({
      where: { action: 'password_changed', entityId: userId },
    });
    expect(entry.outcome).toBe('success');

    const sent = await mailsTo(email, 2);
    expect(sent.at(-1)!.subject).toBe('Tu contraseña de EDIN cambió');

    // Single use.
    await save(token, 'Otra-clave-7').expect(410);
  });

  it('keeps the session of the browser where it was changed (criterion 10)', async () => {
    const { email } = await member();
    const here = cookieOf(await login(email, OLD_PASSWORD).expect(200));
    const elsewhere = cookieOf(await login(email, OLD_PASSWORD).expect(200));
    const token = await linkFor(email);

    await save(token, NEW_PASSWORD, here).expect(200, { signedIn: true });
    await http().get('/auth/me').set('Cookie', here).expect(200);
    await http().get('/auth/me').set('Cookie', elsewhere).expect(401);
  });

  it('treats an expired session in this browser as signed out', async () => {
    const { email, userId } = await member();
    const here = cookieOf(await login(email, OLD_PASSWORD).expect(200));
    await prisma.session.updateMany({
      where: { userId },
      data: { lastActivityAt: new Date(Date.now() - 24 * 60 * 60_000) },
    });
    const token = await linkFor(email);
    await save(token, NEW_PASSWORD, here).expect(200, { signedIn: false });
  });

  it("doesn't keep someone else's session open in this browser", async () => {
    const owner = await member();
    const other = await member();
    const otherCookie = cookieOf(
      await login(other.email, OLD_PASSWORD).expect(200),
    );
    const token = await linkFor(owner.email);
    await save(token, NEW_PASSWORD, otherCookie).expect(200, {
      signedIn: false,
    });
    // The other person's session is not touched either.
    await http().get('/auth/me').set('Cookie', otherCookie).expect(200);
  });

  it("sends the link to the session's account from the signing modal (criterion 3)", async () => {
    await http().post('/password-reset/me').expect(401);
    const { email } = await member();
    const cookie = cookieOf(await login(email, OLD_PASSWORD).expect(200));
    const res = await http()
      .post('/password-reset/me')
      .set('Cookie', cookie)
      .expect(202);
    expect(res.body).toEqual({ email: 'e2***@edin.test' });
    const [sent] = await mailsTo(email);
    expect(sent!.subject).toBe('Creá tu contraseña nueva de EDIN');
  });
});

function tokenIn(text: string): string {
  return /\/reset-password\/([\w-]+)/.exec(text)![1]!;
}

function cookieOf(res: request.Response): string {
  const cookies = res.headers['set-cookie'] as unknown as string[];
  return cookies.find((c) => c.startsWith('edin_session='))!.split(';')[0]!;
}

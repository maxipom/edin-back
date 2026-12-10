import type { INestApplication } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import { Strategy as PassportBaseStrategy } from 'passport';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { UserStatus } from '../src/generated/prisma/client.js';
import type { PrismaService as PrismaServiceType } from '../src/prisma/prisma.service.js';

// Needs the database running (`npm run db:up`), migrated, and a valid .env.
// Uses its own users (e2e-google-*@edin.test), reset before each test.
//
// Google is never called. Two setups:
// - "real strategy": the actual GoogleStrategy with a fake client ID. We only
//   test what happens before talking to Google (redirect and `state` check).
// - "simulated Google": GoogleStrategy is replaced by a fake that takes the
//   Google email from the query string (?email=…&verified=…), so we can test
//   our rules without a Google account.

const FRONTEND = 'http://localhost:3001';
const ACTIVE = 'e2e-google-active@edin.test';
const DISABLED = 'e2e-google-disabled@edin.test';
const PENDING = 'e2e-google-pending@edin.test';
const LOCKED = 'e2e-google-locked@edin.test';

/**
 * Minimal Passport strategy standing in for Google. Like the real one, it
 * calls the verify callback with (req, accessToken, refreshToken, profile).
 */
class FakeGoogleOAuth extends PassportBaseStrategy {
  override name = 'google';

  constructor(
    private readonly verify: (
      req: Request,
      accessToken: string,
      refreshToken: string,
      profile: unknown,
      done: (err: unknown, user?: unknown) => void,
    ) => void,
  ) {
    super();
  }

  override authenticate(req: Request): void {
    if (req.query['error'] === 'access_denied') {
      this.fail({ message: 'cancelled' }, 403);
      return;
    }
    const email = req.query['email'];
    if (typeof email !== 'string') {
      this.redirect('https://accounts.google.test/o/oauth2/v2/auth');
      return;
    }
    const profile = {
      id: 'google-sub',
      emails: [{ value: email, verified: req.query['verified'] !== 'false' }],
    };
    this.verify(req, 'access', 'refresh', profile, (err, user) => {
      if (err) this.error(err as Error);
      else if (user) this.success(user);
      else this.fail();
    });
  }
}

async function createApp(simulateGoogle: boolean) {
  // Set before importing AppModule: ConfigModule reads the environment when
  // the module is loaded.
  process.env['GOOGLE_CLIENT_ID'] = 'test-client-id';
  process.env['GOOGLE_CLIENT_SECRET'] = 'test-client-secret';
  process.env['FRONTEND_URL'] = FRONTEND;
  const { AppModule } = await import('../src/app.module.js');
  const { configureApp } = await import('../src/app.setup.js');
  const { AuthService } = await import('../src/auth/auth.service.js');
  const { GoogleStrategy, googleAccountOf } =
    await import('../src/auth/google.strategy.js');
  const { PrismaService } = await import('../src/prisma/prisma.service.js');

  class FakeGoogleStrategy extends PassportStrategy(FakeGoogleOAuth, 'google') {
    constructor(readonly auth: InstanceType<typeof AuthService>) {
      super();
    }
    // Same profile → account mapping as the real strategy.
    validate(
      req: Request,
      _accessToken: string,
      _refreshToken: string,
      profile: Parameters<typeof googleAccountOf>[0],
    ) {
      return this.auth.validateGoogleAccount(googleAccountOf(profile), {
        ip: req.ip,
      });
    }
  }

  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (simulateGoogle) {
    builder = builder.overrideProvider(GoogleStrategy).useFactory({
      factory: (auth: InstanceType<typeof AuthService>) =>
        new FakeGoogleStrategy(auth),
      inject: [AuthService],
    });
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  configureApp(app);
  await app.init();
  return { app, prisma: app.get(PrismaService) };
}

function cookies(res: request.Response): string[] {
  return (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
}

describe('Google login (e2e)', () => {
  afterAll(() => {
    delete process.env['GOOGLE_CLIENT_ID'];
    delete process.env['GOOGLE_CLIENT_SECRET'];
  });

  describe('real strategy', () => {
    let app: INestApplication<App>;

    beforeAll(async () => {
      ({ app } = await createApp(false));
    });
    afterAll(async () => {
      await app.close();
    });

    it('sends the browser to Google with a state and keeps it in a cookie', async () => {
      const res = await request(app.getHttpServer())
        .get('/auth/google')
        .expect(302);
      const location = new URL(res.headers['location'] as string);
      expect(location.hostname).toBe('accounts.google.com');
      expect(location.searchParams.get('client_id')).toBe('test-client-id');
      expect(location.searchParams.get('scope')).toBe('email profile');
      expect(location.searchParams.get('prompt')).toBe('select_account');
      const state = location.searchParams.get('state');
      expect(state).toBeTruthy();

      const stateCookie = cookies(res).find((c) =>
        c.startsWith('edin_oauth_state='),
      );
      expect(stateCookie).toContain(`edin_oauth_state=${state}`);
      expect(stateCookie).toMatch(/HttpOnly/);
      expect(stateCookie).toMatch(/Path=\/auth\/google/);
    });

    it('rejects a callback whose state does not match (login CSRF)', async () => {
      const res = await request(app.getHttpServer())
        .get('/auth/google/callback?code=abc&state=forged')
        .set('Cookie', 'edin_oauth_state=the-real-one')
        .expect(302);
      expect(res.headers['location']).toBe(
        `${FRONTEND}/login?error=GOOGLE_FAILED`,
      );
      expect(cookies(res).some((c) => c.startsWith('edin_session='))).toBe(
        false,
      );
    });
  });

  describe('simulated Google', () => {
    let app: INestApplication<App>;
    let prisma: PrismaServiceType;

    async function prepareUser(
      email: string,
      status: UserStatus,
      locked = false,
    ) {
      const role = await prisma.role.upsert({
        where: { name: 'Dirección' },
        update: {},
        create: { name: 'Dirección', priority: 1, homePath: '/dashboard' },
      });
      const data = {
        status,
        passwordHash: null,
        failedAttempts: locked ? 5 : 0,
        passwordLockedAt: locked ? new Date() : null,
      };
      const user = await prisma.user.upsert({
        where: { email },
        update: data,
        create: {
          email,
          ...data,
          person: { create: { firstName: 'E2E', lastName: 'Google' } },
        },
      });
      await prisma.userRole.upsert({
        where: { userId_roleId: { userId: user.id, roleId: role.id } },
        update: {},
        create: { userId: user.id, roleId: role.id },
      });
      return user;
    }

    const callback = (query: string) =>
      request(app.getHttpServer()).get(`/auth/google/callback?${query}`);

    beforeAll(async () => {
      ({ app, prisma } = await createApp(true));
    });
    beforeEach(async () => {
      await prepareUser(ACTIVE, 'ACTIVE');
      await prepareUser(DISABLED, 'DISABLED');
      await prepareUser(PENDING, 'INVITATION_PENDING');
      await prepareUser(LOCKED, 'ACTIVE', true);
    });
    afterAll(async () => {
      await app.close();
    });

    it('logs in with the invited email and goes to the role home page', async () => {
      const res = await callback(
        `email=${encodeURIComponent(' E2E-Google-Active@edin.test ')}`,
      ).expect(302);
      expect(res.headers['location']).toBe(`${FRONTEND}/dashboard`);

      const session = cookies(res)
        .find((c) => c.startsWith('edin_session='))
        ?.split(';')[0];
      expect(session).toBeDefined();
      const me = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Cookie', session!)
        .expect(200);
      expect(me.body.user.email).toBe(ACTIVE);
    });

    it('rejects an email that is not a team member (criterion 6)', async () => {
      const res = await callback('email=someone@gmail.com').expect(302);
      expect(res.headers['location']).toBe(
        `${FRONTEND}/login?error=GOOGLE_ACCOUNT_NOT_FOUND`,
      );
    });

    it('does not trust an email Google has not verified', async () => {
      const res = await callback(`email=${ACTIVE}&verified=false`).expect(302);
      expect(res.headers['location']).toBe(
        `${FRONTEND}/login?error=GOOGLE_ACCOUNT_NOT_FOUND`,
      );
    });

    it('reports disabled and pending invitation (criteria 7 and 8)', async () => {
      const disabled = await callback(`email=${DISABLED}`).expect(302);
      expect(disabled.headers['location']).toBe(
        `${FRONTEND}/login?error=USER_DISABLED`,
      );
      const pending = await callback(`email=${PENDING}`).expect(302);
      expect(pending.headers['location']).toBe(
        `${FRONTEND}/login?error=INVITATION_PENDING`,
      );
    });

    it('still lets in a user whose password login is locked (criterion 5)', async () => {
      const res = await callback(`email=${LOCKED}`).expect(302);
      expect(res.headers['location']).toBe(`${FRONTEND}/dashboard`);
    });

    it('goes back to login when the person cancels on Google', async () => {
      const res = await callback('error=access_denied').expect(302);
      expect(res.headers['location']).toBe(
        `${FRONTEND}/login?error=GOOGLE_CANCELLED`,
      );
    });

    it('records Google logins and failed attempts (criterion 14)', async () => {
      const since = new Date();
      await callback(`email=${ACTIVE}`).expect(302);
      await callback(`email=${DISABLED}`).expect(302);
      await callback('email=stranger@gmail.com').expect(302);

      const events = await prisma.activityLog.findMany({
        where: { occurredAt: { gte: since }, details: { contains: 'google' } },
        orderBy: { occurredAt: 'asc' },
      });
      expect(events.map((e) => [e.action, e.details])).toEqual(
        expect.arrayContaining([
          ['login', 'google'],
          ['login_failed', 'google: user disabled'],
          ['login_failed', 'google: unknown email: stranger@gmail.com'],
        ]),
      );
    });
  });
});

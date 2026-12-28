import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import type { UserStatus } from '../src/generated/prisma/client.js';
import { MailSender } from '../src/mail/mail-sender.js';
import { MemoryMailSender } from '../src/mail/memory-mail-sender.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { acceptCurrentTerms } from './terms.js';

export const PASSWORD = 'Test-password-1';

/** The app as in production, with emails kept in memory. */
export async function startApp(mail = new MemoryMailSender()) {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailSender)
    .useValue(mail)
    .compile();
  const app: INestApplication<App> = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return { app, prisma: app.get(PrismaService), mail };
}

/**
 * A test member with exactly these roles (by name) and status, password
 * PASSWORD and the terms accepted. Idempotent: tests can run again.
 */
export async function prepareMember(
  prisma: PrismaService,
  email: string,
  roleNames: string[],
  names: { status?: UserStatus; firstName?: string; lastName?: string } = {},
) {
  const { status = 'ACTIVE', firstName = 'Test', lastName = 'E2e' } = names;
  const roles = await prisma.role.findMany({
    where: { name: { in: roleNames } },
  });
  const passwordHash =
    status === 'INVITATION_PENDING' ? null : await argon2.hash(PASSWORD);
  const user = await prisma.user.upsert({
    where: { email },
    update: {
      status,
      passwordHash,
      failedAttempts: 0,
      passwordLockedAt: null,
      signingFailedAttempts: 0,
      signingLockedAt: null,
      disabledAt: status === 'DISABLED' ? new Date() : null,
      // Names given by the test win over what an earlier run left.
      ...(names.firstName || names.lastName
        ? { person: { update: { firstName, lastName } } }
        : {}),
    },
    create: {
      email,
      status,
      passwordHash,
      disabledAt: status === 'DISABLED' ? new Date() : null,
      person: { create: { firstName, lastName } },
    },
  });
  await prisma.userRole.deleteMany({ where: { userId: user.id } });
  await prisma.userRole.createMany({
    data: roles.map((r) => ({ userId: user.id, roleId: r.id })),
  });
  await acceptCurrentTerms(prisma, user.id);
  return user;
}

/** Logs in and returns the "edin_session=…" cookie. */
export async function login(
  app: INestApplication<App>,
  email: string,
): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/auth/login')
    .send({ email, password: PASSWORD })
    .expect(200);
  const set = res.headers['set-cookie'] as unknown as string[];
  return set.find((c) => c.startsWith('edin_session='))!.split(';')[0]!;
}

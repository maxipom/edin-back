import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { MemoryMailSender } from '../src/mail/memory-mail-sender.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own user:
// e2e-profile@edin.test.
const MEMBER = 'e2e-profile@edin.test';

describe('Profile · my profile (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const mail = new MemoryMailSender();

  beforeAll(async () => {
    ({ app, prisma } = await startApp(mail));
  });

  afterAll(async () => {
    await app.close();
  });

  it('shows my data, roles, areas and the terms I accepted, without logging it (criteria 2, 3, 5 and 8)', async () => {
    const { id } = await prepareMember(prisma, MEMBER, ['Terapeuta'], {
      firstName: 'Ana',
      lastName: 'Gómez',
    });
    const user = await prisma.user.update({
      where: { id },
      data: { person: { update: { pronouns: 'Ella', preferredName: null } } },
    });
    const area = await prisma.area.findUniqueOrThrow({
      where: { name: 'Psicología' },
    });
    await prisma.userArea.upsert({
      where: { userId_areaId: { userId: id, areaId: area.id } },
      update: {},
      create: { userId: id, areaId: area.id },
    });
    const cookie = await login(app, MEMBER);
    const logsBefore = await prisma.activityLog.count({
      where: { actorId: user.personId },
    });

    const res = await request(app.getHttpServer())
      .get('/profile')
      .set('Cookie', cookie)
      .expect(200);
    expect(res.body).toMatchObject({
      firstName: 'Ana',
      lastName: 'Gómez',
      preferredName: null,
      pronouns: 'Ella',
      email: MEMBER,
      roles: ['Terapeuta'],
      areas: ['Psicología'],
      terms: {
        version: expect.any(String) as string,
        acceptedAt: expect.any(String) as string,
      },
    });
    expect(
      await prisma.activityLog.count({ where: { actorId: user.personId } }),
    ).toBe(logsBefore);
  });

  it('changes my chosen name and pronouns, and logs before and after (HU-55, criteria 2, 5, 6 and 13)', async () => {
    const { personId } = await prepareMember(prisma, MEMBER, ['Terapeuta'], {
      firstName: 'Ana',
      lastName: 'Gómez',
    });
    await prisma.person.update({
      where: { id: personId },
      data: { preferredName: null, pronouns: null },
    });
    const cookie = await login(app, MEMBER);
    const save = (body: object) =>
      request(app.getHttpServer())
        .patch('/profile')
        .set('Cookie', cookie)
        .send(body);

    const res = await save({
      preferredName: '  Ani ',
      pronouns: 'Elle',
    }).expect(200);
    expect(res.body).toMatchObject({
      firstName: 'Ana',
      preferredName: 'Ani',
      pronouns: 'Elle',
    });
    // The menu reads the session user: it shows the chosen name right away.
    const me = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Cookie', cookie)
      .expect(200);
    expect(me.body.user).toMatchObject({ firstName: 'Ani', lastName: 'Gómez' });

    // Only spaces counts as empty; same values log nothing.
    await save({ preferredName: '   ', pronouns: null }).expect(200);
    await save({ preferredName: null, pronouns: null }).expect(200);
    const logs = await prisma.activityLog.findMany({
      where: { action: 'profile_updated', entityId: personId },
      orderBy: { occurredAt: 'desc' },
      take: 2,
    });
    expect(logs.map((l) => JSON.parse(l.details!))).toEqual([
      {
        before: { preferredName: 'Ani', pronouns: 'Elle' },
        after: { preferredName: null, pronouns: null },
      },
      {
        before: { preferredName: null, pronouns: null },
        after: { preferredName: 'Ani', pronouns: 'Elle' },
      },
    ]);
    expect(logs[0]!.actorId).toBe(personId);

    const tooLong = await save({
      preferredName: 'x'.repeat(41),
      pronouns: 'y'.repeat(21),
    }).expect(400);
    expect(tooLong.body.fields).toEqual({
      preferredName: 'TOO_LONG',
      pronouns: 'TOO_LONG',
    });
  });

  it('needs a session', async () => {
    await request(app.getHttpServer()).get('/profile').expect(401);
    await request(app.getHttpServer())
      .patch('/profile')
      .send({ preferredName: null, pronouns: null })
      .expect(401);
  });
});

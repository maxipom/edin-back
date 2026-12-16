import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { MemoryMailSender } from '../src/mail/memory-mail-sender.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { login, prepareMember, startApp } from './helpers.js';

// Needs the database running (`npm run db:up`). Own users:
// e2e-edit-*@edin.test.
const DIRECTOR = 'e2e-edit-director@edin.test';
const MEMBER = 'e2e-edit-member@edin.test';

describe('Team · modify member (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  const mail = new MemoryMailSender();
  let director: string;
  let directorId: string;
  let memberId: string;
  let roles: Record<string, string>;
  let counter = 0;

  const patch = (userId: string, body: object) =>
    request(app.getHttpServer())
      .patch(`/team/members/${userId}`)
      .set('Cookie', director)
      .send(body);

  const body = (overrides: object = {}) => ({
    firstName: 'Ana',
    lastName: 'Gómez',
    email: MEMBER,
    roleIds: [roles['Terapeuta']],
    areaIds: [],
    ...overrides,
  });

  beforeAll(async () => {
    ({ app, prisma } = await startApp(mail));
    roles = Object.fromEntries(
      (await prisma.role.findMany()).map((r) => [r.name, r.id]),
    );
    ({ id: directorId } = await prepareMember(prisma, DIRECTOR, ['Dirección']));
    director = await login(app, DIRECTOR);
  });

  beforeEach(async () => {
    ({ id: memberId } = await prepareMember(prisma, MEMBER, ['Terapeuta'], {
      firstName: 'Ana',
      lastName: 'Gomez',
    }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('saves names, roles and areas and logs before and after (criteria 2, 9 and 11)', async () => {
    const memberCookie = await login(app, MEMBER);
    const res = await patch(
      memberId,
      body({ roleIds: [roles['Terapeuta'], roles['Coordinación']] }),
    ).expect(200);
    expect(res.body.invitationResent).toBe(false);
    expect(res.body.member).toMatchObject({
      lastName: 'Gómez',
      roles: ['Coordinación', 'Terapeuta'],
    });

    // Same session, new permissions (Coordinación sees the team).
    await request(app.getHttpServer())
      .get('/team/members')
      .set('Cookie', memberCookie)
      .expect(200);

    const log = await prisma.activityLog.findFirstOrThrow({
      where: { action: 'member_updated', entityId: memberId },
      orderBy: { occurredAt: 'desc' },
    });
    expect(JSON.parse(log.details!)).toEqual({
      before: { lastName: 'Gomez', roles: ['Terapeuta'] },
      after: { lastName: 'Gómez', roles: ['Coordinación', 'Terapeuta'] },
    });
  });

  it('Dirección sets the chosen name and pronouns; omitting them keeps them (HU-55, criteria 9, 10 and 13)', async () => {
    await prisma.person.updateMany({
      where: { user: { id: memberId } },
      data: { preferredName: null, pronouns: null },
    });
    const res = await patch(
      memberId,
      body({ lastName: 'Gomez', preferredName: 'Ani', pronouns: 'Ella' }),
    ).expect(200);
    expect(res.body.member).toMatchObject({
      firstName: 'Ani',
      registeredFirstName: 'Ana',
      preferredName: 'Ani',
      pronouns: 'Ella',
    });
    const log = await prisma.activityLog.findFirstOrThrow({
      where: { action: 'member_updated', entityId: memberId },
      orderBy: { occurredAt: 'desc' },
    });
    expect(JSON.parse(log.details!)).toEqual({
      before: { preferredName: null, pronouns: null },
      after: { preferredName: 'Ani', pronouns: 'Ella' },
    });

    // A client that doesn't send them doesn't erase them.
    const kept = await patch(memberId, body({ lastName: 'Gomez' })).expect(200);
    expect(kept.body.member).toMatchObject({ preferredName: 'Ani' });
    await prisma.person.updateMany({
      where: { user: { id: memberId } },
      data: { preferredName: null, pronouns: null },
    });
  });

  it('same rules as inviting (criterion 2)', async () => {
    const res = await patch(
      memberId,
      body({ firstName: ' ', roleIds: [] }),
    ).expect(400);
    expect(res.body.fields).toEqual({
      firstName: 'REQUIRED',
      roleIds: 'REQUIRED',
    });
  });

  it("the email of someone who already joined can't change (criterion 3)", async () => {
    const res = await patch(
      memberId,
      body({ email: 'other@edin.test' }),
    ).expect(422);
    expect(res.body.fields).toEqual({ email: 'LOCKED' });
  });

  it('a pending invitation: new email, new link (criterion 4)', async () => {
    const { id } = await prepareMember(
      prisma,
      `e2e-edit-invited-${Date.now()}-${counter++}@edin.test`,
      ['Terapeuta'],
      { status: 'INVITATION_PENDING' },
    );
    await prisma.invitation.create({
      data: {
        userId: id,
        tokenHash: `old-${id}`,
        invitedById: (
          await prisma.user.findUniqueOrThrow({
            where: { id: directorId },
          })
        ).personId,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const newEmail = `e2e-edit-new-${Date.now()}-${counter++}@edin.test`;
    const res = await patch(id, body({ email: newEmail })).expect(200);
    expect(res.body.invitationResent).toBe(true);
    expect(res.body.member.email).toBe(newEmail);
    expect(mail.sent.at(-1)!.to).toBe(newEmail);
    const old = await prisma.invitation.findFirstOrThrow({
      where: { tokenHash: `old-${id}` },
    });
    expect(old.supersededAt).not.toBeNull();

    const taken = await patch(id, body({ email: DIRECTOR })).expect(409);
    expect(taken.body.code).toBe('EMAIL_TAKEN');
  });
});
